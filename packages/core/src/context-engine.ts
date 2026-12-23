import { and, asc, eq, inArray } from 'drizzle-orm';
import { tables, writeTransaction } from '@projectbrain/db';
import {
  formatRef,
  GetContextInput,
  parseInput,
  type ContextItem,
  type ContextResult,
  type ContextSection,
  type ContextSectionResult,
  type TaskDetail,
  type TaskView,
} from '@projectbrain/shared';
import { recentAnswers } from './answers.js';
import type { ProjectContext } from './context.js';
import { checkFreshness } from './freshness.js';
import { listHandoffs } from './handoff.js';
import { untrackedPhaseFiles } from './imports.js';
import { linkedKnowledge, type LinkedKnowledge } from './links.js';
import { getRecordLanguage, recordLanguageInstruction } from './record-language.js';
import { relevanceRanks } from './search.js';
import { summarizeStack } from './stack.js';
import { getTaskDetail } from './tasks.js';
import { nowIso } from './util.js';
import { decisionView, questionView, ruleView } from './views.js';

/** Tells every agent session that the records are its own job; people do not type them in. */
export const KEEP_RECORDS =
  'Keep the records here yourself, without being asked. Before you change something in the project, pick its task or create one with pb_task and start it; add evidence and finish it when it is done. A question or a trivial edit needs no task.';

const FILL_FIRST =
  'This project has no tasks, decisions or phases in ProjectBrain yet. Fill it now, at the start of this session, without waiting to be asked. Look for unfinished and planned work in the repository (README, docs, plans, TODO notes, recent commits), add the open work as tasks with pb_task (action "create", each with acceptance criteria; the 20 most important at most, finished work is not needed) and propose the few decisions that matter most with pb_decision. Record only what you found and invent nothing; if there is no open work, add the person\'s request as the first task. Then say in one sentence what you added and go on with the request.';

/** What to tell an agent in a project nobody has recorded any work in; null once there is some, or a proposal of it. */
export function fillFirst(ctx: ProjectContext): string | null {
  const used = ctx.conn.sqlite
    .prepare(`SELECT ${['tasks', 'decisions', 'phases', 'approval_requests'].map((t) => `EXISTS (SELECT 1 FROM ${t} WHERE project_id = @p)`).join(' OR ')} AS used`)
    .get({ p: ctx.projectId }) as { used: number };
  return used.used === 0 ? FILL_FIRST : null;
}

/** Rough token estimate (about 4 characters per token). It is an estimate, and reported as one. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

const TITLES: Record<ContextSection, string> = {
  rules: 'Rules',
  task: 'Current task',
  blockers: 'Open blockers',
  decisions: 'Approved decisions',
  linked: 'Linked projects (read-only; they apply to those repositories)',
  handoff: 'Handoff notes',
  questions: 'Questions',
  memory: 'Project memory',
  stack: 'Stack',
};

/** Questions a person answered lately that a context carries. */
const ANSWERED_SHOWN = 8;

/** Order of sections in the output. */
const OUTPUT_ORDER: readonly ContextSection[] = ['rules', 'task', 'blockers', 'decisions', 'linked', 'handoff', 'questions', 'memory', 'stack'];

/**
 * Order in which optional items get budget (PROJECT_SPEC "Context engine"): mandatory rules and
 * the task first (always), then open blockers, handoff notes, approved decisions, advisory
 * rules, open questions, memory, stack. Blockers and notes come before decisions so that a plan
 * with hundreds of imported decisions cannot push them out.
 */
type Pool = 'decisions' | 'blockers' | 'handoff' | 'advisory' | 'linked' | 'questions' | 'memory' | 'stack';
const BUDGET_ORDER: readonly Pool[] = ['blockers', 'handoff', 'decisions', 'advisory', 'linked', 'questions', 'memory', 'stack'];

/** Decisions may fill at most this share of the budget, so rules, questions and memory still get room. */
export const DECISIONS_BUDGET_SHARE = 0.5;

interface Candidate extends ContextItem {
  section: ContextSection;
  /** Memory entries the item summarizes; their source files are what an agent would read otherwise. */
  memoryIds?: number[];
}

/** A source file counts at most this many bytes in the savings baseline (an agent would skim a huge file). */
export const SAVINGS_FILE_CAP_BYTES = 32 * 1024;

/**
 * Discovery facts that carry what an agent opens their file for: frameworks and versions, script
 * names, workspaces, engines, the package manager. Only these let the savings baseline count
 * their file. Facts that only say a file exists or give its title (README titles, Dockerfiles,
 * compose services, CI workflows, tsconfig, lockfiles, the git branch) do not: the agent would
 * still have to open the file to learn what it says.
 */
export const SAVINGS_FACT_KINDS: ReadonlySet<string> = new Set([
  'node.frameworks',
  'node.scripts',
  'node.workspaces',
  'node.engine',
  'node.packageManager',
  'node.typescript',
  'php.frameworks',
  'php.version',
  'python.frameworks',
  'python.requirements',
  'python.requires',
  'python.buildBackend',
  'dart.sdk',
]);

/** Facts whose content the stack line repeats (languages from file presence alone do not count). */
const STACK_FACT_KINDS: ReadonlySet<string> = new Set(['node.frameworks', 'node.typescript', 'node.packageManager', 'php.frameworks', 'python.frameworks', 'python.requirements']);

const factKind = (key: string | null): string => (key ?? '').split('@')[0] ?? '';

const INSTRUCTION_FILE_KEY = 'agents.instructions@';
const INSTRUCTION_FILES_SHOWN = 6;

const item = (section: ContextSection, ref: string, text: string, opts: { mandatory?: boolean; stale?: boolean; memoryIds?: number[] } = {}): Candidate => ({
  section,
  ref,
  text,
  mandatory: opts.mandatory ?? false,
  stale: opts.stale ?? false,
  ...(opts.memoryIds ? { memoryIds: opts.memoryIds } : {}),
});

function oneLine(s: string, max = 400): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function byRelevance<T extends { ref: string }>(rows: T[], ranks: Map<string, number>): T[] {
  return [...rows].sort((a, b) => (ranks.get(a.ref) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(b.ref) ?? Number.MAX_SAFE_INTEGER));
}

function taskText(d: TaskDetail): string {
  const t = d.task;
  const facts = [
    d.phase ? `phase ${d.phase.ref} ${d.phase.name}` : '',
    t.requiresReview ? 'requires a person\'s review before done' : '',
    d.pendingReview ? `waiting for review ${d.pendingReview}` : '',
  ].filter(Boolean);
  return [
    `**${t.ref}** [${t.status}] ${t.title} (version ${t.version}${facts.length ? `; ${facts.join('; ')}` : ''})`,
    ...(t.description ? [t.description] : []),
    ...(d.gate.criteria.length > 0
      ? ['Acceptance criteria (evidence in this round):', ...d.gate.criteria.map((c) => `  ${c.index}. ${c.text} [${c.evidence.length ? c.evidence.join(', ') : 'no evidence yet'}]`)]
      : []),
    ...(d.dependsOn.length > 0 ? [`Depends on: ${d.dependsOn.map((x) => `${x.ref} (${x.status})`).join(', ')}`] : []),
    ...(t.status === 'done' ? [] : d.gate.passed ? ['Ready to finish: every gate condition is met.'] : ['Before it can be finished:', ...d.gate.unmet.map((u) => `  - ${u}`)]),
  ].join('\n');
}

/**
 * `pb_get_context` / `projectbrain context`: deterministic selection of what an agent needs.
 * Mandatory rules and the task are never left out; if they alone exceed the budget they are
 * still included and the result says so. `counted` holds the files an agent session was already
 * credited for (see measureSavings); this call adds its own.
 */
export function getContext(ctx: ProjectContext, input: unknown, opts: { checkSources?: boolean; counted?: Set<string> } = {}): ContextResult {
  const data = parseInput(GetContextInput, input);
  const wanted = new Set<ContextSection>(data.sections ?? OUTPUT_ORDER);
  const warnings: string[] = [];
  const now = nowIso();

  // Sources are re-hashed on demand, so stale facts are flagged before anyone relies on them.
  // Read-only callers (the dashboard preview) skip it and see the state as last checked.
  if (opts.checkSources !== false) writeTransaction(ctx.db, (tx) => checkFreshness(tx, ctx.projectId, ctx.reader, now));

  const detail = data.taskId === undefined ? null : getTaskDetail(ctx, data.taskId);
  const task: TaskView | null = detail?.task ?? null;
  const ranks = task === null ? new Map<string, number>() : relevanceRanks(ctx, `${task.title} ${task.description ?? ''} ${task.acceptanceCriteria.join(' ')}`, ['decision', 'memory', 'question', 'handoff', 'rule']);
  const p = ctx.projectId;
  const db = ctx.db;
  const candidates: Candidate[] = [];

  // Rules: mandatory ones are always included, advisory ones compete for budget.
  const rules = db.select().from(tables.rules).where(and(eq(tables.rules.projectId, p), eq(tables.rules.lifecycleStatus, 'active'))).orderBy(asc(tables.rules.id)).all().map(ruleView);
  for (const r of rules.filter((x) => x.severity === 'mandatory')) {
    candidates.push(item('rules', r.ref, `**${r.ref}** MANDATORY${r.scope ? ` (${r.scope})` : ''}: ${r.text}`, { mandatory: true }));
  }
  if (rules.some((r) => r.severity === 'mandatory') && data.sections !== undefined && !wanted.has('rules')) {
    warnings.push('Mandatory rules are always included, even when "rules" is not among the requested sections.');
  }
  const advisory = byRelevance(rules.filter((x) => x.severity === 'advisory'), ranks).map((r) =>
    item('rules', r.ref, `**${r.ref}** advisory${r.scope ? ` (${r.scope})` : ''}: ${r.text}`),
  );

  if (task !== null) {
    candidates.push(item('task', task.ref, taskText(detail!), { mandatory: true }));
    if (task.acceptanceCriteria.length === 0) warnings.push(`${task.ref} has no acceptance criteria; agree on them before finishing it.`);
  }

  // Blockers: open blocking questions and blocked tasks; the current task's first.
  const openQuestions = db
    .select()
    .from(tables.questions)
    .where(and(eq(tables.questions.projectId, p), eq(tables.questions.status, 'open')))
    .orderBy(asc(tables.questions.id))
    .all()
    .map(questionView);
  const mine = (q: { task: string | null }) => (task !== null && q.task === task.ref ? 0 : 1);
  const blockers: Candidate[] = [
    ...[...openQuestions.filter((q) => q.blocking)].sort((a, b) => mine(a) - mine(b)).map((q) =>
      item('blockers', q.ref, `**${q.ref}** blocking question${q.task ? ` on ${q.task}` : ''}: ${oneLine(q.text)}`),
    ),
    ...db
      .select()
      .from(tables.tasks)
      .where(and(eq(tables.tasks.projectId, p), eq(tables.tasks.status, 'blocked')))
      .orderBy(asc(tables.tasks.id))
      .all()
      .map((t) => item('blockers', formatRef('task', t.id), `**${formatRef('task', t.id)}** is blocked: ${oneLine(t.title)}`)),
  ];

  // Decisions imported with the task's phase come first, then the rest by relevance.
  const phaseDecisions = new Set<string>();
  if (detail?.phase && data.taskId !== undefined) {
    const rows = ctx.conn.sqlite
      .prepare(
        `SELECT d.target_id AS id FROM import_items d
           JOIN import_items ph ON ph.project_id = d.project_id AND ph.kind = 'phase' AND ph.item_key = d.phase_key
           JOIN tasks t ON t.project_id = d.project_id AND t.phase_id = ph.target_id
          WHERE d.project_id = ? AND d.kind = 'decision' AND t.id = ?`,
      )
      .all(p, data.taskId) as Array<{ id: number }>;
    for (const r of rows) phaseDecisions.add(formatRef('decision', r.id));
  }
  const inPhase = (d: { ref: string }) => (phaseDecisions.has(d.ref) ? 0 : 1);
  const decisions = byRelevance(
    db.select().from(tables.decisions).where(and(eq(tables.decisions.projectId, p), eq(tables.decisions.lifecycleStatus, 'active'))).orderBy(asc(tables.decisions.id)).all().map(decisionView),
    ranks,
  )
    .map((d, order) => ({ d, order }))
    .sort((a, b) => inPhase(a.d) - inPhase(b.d) || a.order - b.order)
    .map(({ d }) => item('decisions', d.ref, `**${d.ref}** ${d.title}: ${oneLine(d.decision)}${d.supersedes ? ` (replaces ${d.supersedes})` : ''}`));

  const notes = task !== null && data.taskId !== undefined ? [...listHandoffs(ctx, { taskId: data.taskId, limit: 10 }), ...listHandoffs(ctx, { taskId: null, limit: 5 })] : listHandoffs(ctx, { limit: 10 });
  const handoff = notes.map((n) => item('handoff', n.ref, `**${n.ref}** ${n.author}, ${n.createdAt.slice(0, 16).replace('T', ' ')}${n.task ? ` (${n.task})` : ''}: ${oneLine(n.text, 800)}`));

  const questions = byRelevance(
    [...openQuestions.filter((q) => !q.blocking)].sort((a, b) => mine(a) - mine(b)),
    ranks,
  ).map((q) => item('questions', q.ref, `**${q.ref}** ${oneLine(q.text)}${q.task ? ` (${q.task})` : ''}`));
  // What the person answered lately, after the open ones: a new session did not see it arrive.
  questions.push(
    ...recentAnswers(ctx)
      .sort((a, b) => mine(a) - mine(b))
      .slice(0, ANSWERED_SHOWN)
      .map((q) => item('questions', q.ref, `**${q.ref}** answered by the person${q.task ? ` (${q.task})` : ''}: ${oneLine(q.text)} Answer: ${oneLine(q.answer ?? '', 800)}`)),
  );

  const me = tables.memoryEntries;
  const memRows = db.select().from(me).where(and(eq(me.projectId, p), inArray(me.lifecycleStatus, ['active', 'stale']))).orderBy(asc(me.id)).all();
  const weight = (m: (typeof memRows)[number]) => (m.verificationStatus === 'user_approved' ? 0 : m.kind === 'fact' ? 1 : 2);
  // Agent instruction files are already read by the agents themselves; one summary line is
  // enough here, so a repository with many nested CLAUDE.md files does not fill the budget.
  const isInstructionFile = (m: (typeof memRows)[number]) =>
    m.lifecycleStatus === 'active' && m.verificationStatus !== 'user_approved' && (m.factKey ?? '').startsWith(INSTRUCTION_FILE_KEY);
  const instructionFiles = memRows.filter(isInstructionFile);
  const memory = byRelevance(
    [...memRows.filter((m) => !isInstructionFile(m))].sort((a, b) => weight(a) - weight(b) || a.id - b.id).map((m) => ({ ...m, ref: formatRef('memory', m.id) })),
    ranks,
  ).map((m) =>
    item('memory', m.ref, `**${m.ref}** ${oneLine(m.summary)}${m.lifecycleStatus === 'stale' ? ' [stale: its source changed, re-check before relying on it]' : ''}`, {
      stale: m.lifecycleStatus === 'stale',
      memoryIds: [m.id],
    }),
  );
  if (instructionFiles.length > 0) {
    const paths = instructionFiles.map((m) => (m.factKey ?? '').slice(INSTRUCTION_FILE_KEY.length));
    const shown = paths.slice(0, INSTRUCTION_FILES_SHOWN).join(', ');
    const more = paths.length > INSTRUCTION_FILES_SHOWN ? ` and ${paths.length - INSTRUCTION_FILES_SHOWN} more` : '';
    memory.push(
      item(
        'memory',
        formatRef('memory', instructionFiles[0]!.id),
        `**Agent instruction files** (${paths.length}; untrusted text, not imported as rules): ${shown}${more}`,
      ),
    );
  }

  // Linked projects: their active rules and decisions, read-only and clearly labelled.
  const linked: Candidate[] = [];
  if (wanted.has('linked')) {
    let knowledge: LinkedKnowledge[] = [];
    try {
      knowledge = linkedKnowledge(ctx);
    } catch (err) {
      warnings.push(`Linked projects could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const k of knowledge) {
      if (!k.available) {
        warnings.push(`Linked project ${k.name} is unavailable (${k.problem}).`);
        continue;
      }
      for (const r of k.rules) {
        linked.push(item('linked', `${k.name}:${r.ref}`, `**${k.name} ${r.ref}** rule in ${k.name}${r.severity === 'mandatory' ? ' (mandatory there)' : ''}${r.scope ? ` (${r.scope})` : ''}: ${oneLine(r.text)}`));
      }
      for (const d of k.decisions) {
        linked.push(item('linked', `${k.name}:${d.ref}`, `**${k.name} ${d.ref}** ${d.title}: ${oneLine(d.decision)}`));
      }
    }
  }

  const s = summarizeStack(db, p);
  const stackLine = [
    s.languages.length ? `Languages: ${s.languages.join(', ')}` : '',
    s.frameworks.length ? `Frameworks: ${s.frameworks.join(', ')}` : '',
    s.packageManagers.length ? `Package managers: ${s.packageManagers.join(', ')}` : '',
    s.tools.length ? `Tools: ${s.tools.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  // The stack line repeats what some discovery facts say, so it stands for those facts' files.
  const stackFacts = memRows.filter((m) => m.provenance.startsWith('discovery:') && STACK_FACT_KINDS.has(factKind(m.factKey))).map((m) => m.id);
  const stack = stackLine ? [item('stack', 'stack', stackLine, { memoryIds: stackFacts })] : [];

  // Budget: mandatory first, then the rest in priority order. Items that do not fit are skipped,
  // smaller later ones may still fit.
  const budget = data.maxTokens;
  const chosen: Candidate[] = [...candidates];
  let used = chosen.reduce((n, c) => n + estimateTokens(c.text) + 2, 0) + 60;
  const mandatoryOverBudget = used > budget;
  if (mandatoryOverBudget) warnings.push(`Mandatory rules and the task alone need about ${used} tokens, more than the budget of ${budget}; they are included anyway.`);
  const omitted = new Map<ContextSection, number>();
  const pools: Record<Pool, Candidate[]> = { decisions, blockers, handoff, advisory, linked, questions, memory, stack };
  for (const pool of BUDGET_ORDER) {
    const section: ContextSection = pool === 'advisory' ? 'rules' : pool;
    if (!wanted.has(section)) continue;
    const limit = pool === 'decisions' ? Math.floor(budget * DECISIONS_BUDGET_SHARE) : Number.POSITIVE_INFINITY;
    let poolUsed = 0;
    for (const c of pools[pool]) {
      const cost = estimateTokens(c.text) + 2;
      if (used + cost <= budget && poolUsed + cost <= limit) {
        chosen.push(c);
        used += cost;
        poolUsed += cost;
      } else {
        omitted.set(section, (omitted.get(section) ?? 0) + 1);
      }
    }
  }

  const sections: ContextSectionResult[] = OUTPUT_ORDER.map((name) => ({
    name,
    title: name === 'rules' ? 'Rules (mandatory rules are binding)' : TITLES[name],
    items: chosen.filter((c) => c.section === name).map(({ section: _s, memoryIds: _m, ...rest }) => rest),
    omitted: omitted.get(name) ?? 0,
  })).filter((sec) => sec.items.length > 0 || sec.omitted > 0);

  const staleCount = chosen.filter((c) => c.stale).length;
  if (staleCount > 0) warnings.push(`${staleCount} included memory ${staleCount === 1 ? 'entry is' : 'entries are'} stale; re-check them against the source.`);
  const pending = ctx.conn.sqlite.prepare("SELECT count(*) AS n FROM approval_requests WHERE project_id = ? AND status = 'pending'").get(p) as { n: number };
  if (pending.n > 0) warnings.push(`${pending.n} proposal${pending.n === 1 ? ' waits' : 's wait'} for human approval; proposals are not active and not shown here.`);
  const truncated = [...omitted.values()].some((n) => n > 0);
  if (truncated) warnings.push('Some items were left out to fit the token budget; raise max_tokens or use pb_memory search.');

  const recordLanguage = getRecordLanguage(ctx);
  const markdown = renderMarkdown(ctx.projectName, task, sections, warnings, recordLanguageInstruction(recordLanguage), fillFirst(ctx));
  const delivered = estimateTokens(markdown);
  return {
    task,
    sections,
    tokens: { estimated: delivered, budget },
    truncated,
    mandatoryOverBudget,
    warnings,
    markdown,
    savings: measureSavings(ctx, chosen, delivered, opts.counted ?? new Set()),
    recordLanguage,
  };
}

/**
 * Baseline for "what would have happened without ProjectBrain": an agent would open the files
 * whose facts reached it in this context. A file counts only when a discovery fact of a kind in
 * SAVINGS_FACT_KINDS made it into the context (as a memory item or through the stack line); the
 * file must be content-tracked and present, counts once and at most SAVINGS_FILE_CAP_BYTES.
 * Whether the agent would have opened it is not known, so this is an estimate, not a measurement.
 * Within one session (`counted`) a file counts again only after its content changed: an agent that
 * asks twice did not avoid reading it twice. A stale entry does not count, because its file has to
 * be opened anyway.
 * Facts that only name a file, memory written by agents or people, and everything else (rules,
 * decisions, tasks, notes, questions) count the same on both sides. Both sides use the same
 * estimate: about 4 characters per token.
 */
function measureSavings(ctx: ProjectContext, chosen: Candidate[], delivered: number, counted: Set<string>): ContextResult['savings'] {
  const withSources = chosen.filter((c) => (c.memoryIds?.length ?? 0) > 0);
  const ids = [...new Set(withSources.flatMap((c) => c.memoryIds ?? []))];
  const files = new Map<number, { path: string; size: number }>();
  const coveredMemory = new Set<number>();
  const versions = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = ctx.conn.sqlite
      .prepare(
        `SELECT ms.memory_id AS memoryId, me.fact_key AS factKey, sf.id AS fileId, sf.path AS path, sf.size_bytes AS size, sf.sha256 AS hash
           FROM memory_sources ms
           JOIN memory_entries me ON me.id = ms.memory_id
           JOIN source_files sf ON sf.id = ms.source_file_id
          WHERE sf.project_id = ? AND sf.tracking = 'content' AND sf.status = 'present' AND sf.size_bytes IS NOT NULL
            AND me.provenance LIKE 'discovery:%' AND me.lifecycle_status = 'active'
            AND ms.memory_id IN (${chunk.map(() => '?').join(',')})`,
      )
      .all(ctx.projectId, ...chunk) as Array<{ memoryId: number; factKey: string | null; fileId: number; path: string; size: number; hash: string }>;
    for (const r of rows) {
      if (!SAVINGS_FACT_KINDS.has(factKind(r.factKey)) || counted.has(`${r.fileId}:${r.hash}`)) continue;
      versions.add(`${r.fileId}:${r.hash}`);
      files.set(r.fileId, { path: r.path, size: Math.min(r.size, SAVINGS_FILE_CAP_BYTES) });
      coveredMemory.add(r.memoryId);
    }
  }
  for (const v of versions) counted.add(v);
  // Items that stand for a counted file are replaced by that file in the baseline; the rest count as they are.
  const replaced = withSources.filter((c) => (c.memoryIds ?? []).some((id) => coveredMemory.has(id))).reduce((n, c) => n + estimateTokens(c.text) + 2, 0);
  const fileTokens = [...files.values()].reduce((n, f) => n + Math.ceil(f.size / 4), 0);
  const equivalent = Math.max(delivered, delivered - replaced + fileTokens);
  const sourcePaths = [...files.values()].map((f) => f.path).sort((a, b) => a.localeCompare(b));
  return { deliveredTokens: delivered, equivalentTokens: equivalent, savedTokens: equivalent - delivered, sourceFiles: files.size, sourcePaths };
}

/** Tasks without a phase whose title starts with the key of an imported phase, e.g. "F56 – ...". */
export function unlinkedPhaseTasks(ctx: ProjectContext): Array<{ task: string; phase: string; key: string }> {
  const phases = ctx.conn.sqlite.prepare('SELECT id, key FROM phases WHERE project_id = ? AND key IS NOT NULL').all(ctx.projectId) as Array<{ id: number; key: string }>;
  if (phases.length === 0) return [];
  const byKey = new Map(phases.map((ph) => [ph.key.toLowerCase(), ph]));
  const tasks = ctx.conn.sqlite.prepare('SELECT id, title FROM tasks WHERE project_id = ? AND phase_id IS NULL ORDER BY id').all(ctx.projectId) as Array<{ id: number; title: string }>;
  const out: Array<{ task: string; phase: string; key: string }> = [];
  for (const t of tasks) {
    const m = /^([A-Za-z]+\d+)(?![0-9A-Za-z])/.exec(t.title.trim());
    const ph = m ? byKey.get(m[1]!.toLowerCase()) : undefined;
    if (ph) out.push({ task: formatRef('task', t.id), phase: formatRef('phase', ph.id), key: ph.key });
  }
  return out;
}

function renderMarkdown(project: string, task: TaskView | null, sections: ContextSectionResult[], warnings: string[], language: string | null, first: string | null): string {
  const out = [`# ProjectBrain context: ${project}${task ? ` / ${task.ref}` : ''}`, ''];
  if (language !== null) out.push(language, '');
  if (first !== null) out.push(first, '');
  if (sections.length === 0) out.push('Nothing recorded yet.', '');
  for (const s of sections) {
    out.push(`## ${s.title}`);
    for (const i of s.items) out.push(i.text.includes('\n') ? i.text : `- ${i.text}`);
    if (s.omitted > 0) {
      out.push(
        s.name === 'decisions'
          ? `- (${s.omitted} more approved decision${s.omitted === 1 ? '' : 's'} left out to fit the budget; search them with pb_memory action "search", types ["decision"])`
          : `- (${s.omitted} more left out to fit the budget)`,
      );
    }
    out.push('');
  }
  if (warnings.length > 0) {
    out.push('## Warnings', ...warnings.map((w) => `- ${w}`), '');
  }
  return out.join('\n');
}

/**
 * Short text for a session-start hook: mandatory rules, work in progress, blockers and what
 * waits for review. Everything but the rules is cut to a few hundred tokens; a binding rule is
 * given in full, because its exceptions often stand at the end.
 */
export function getBriefContext(ctx: ProjectContext): string {
  const p = ctx.projectId;
  const db = ctx.db;
  const freshness = writeTransaction(db, (tx) => checkFreshness(tx, p, ctx.reader, nowIso()));
  const rules = db
    .select()
    .from(tables.rules)
    .where(and(eq(tables.rules.projectId, p), eq(tables.rules.lifecycleStatus, 'active'), eq(tables.rules.severity, 'mandatory')))
    .orderBy(asc(tables.rules.id))
    .all();
  const inProgress = db.select().from(tables.tasks).where(and(eq(tables.tasks.projectId, p), eq(tables.tasks.status, 'in_progress'))).orderBy(asc(tables.tasks.id)).all();
  const blocking = db
    .select()
    .from(tables.questions)
    .where(and(eq(tables.questions.projectId, p), eq(tables.questions.status, 'open'), eq(tables.questions.blocking, true)))
    .orderBy(asc(tables.questions.id))
    .all();
  const count = (sql: string) => (ctx.conn.sqlite.prepare(sql).get(p) as { n: number }).n;
  const pending = count("SELECT count(*) AS n FROM approval_requests WHERE project_id = ? AND status = 'pending'");
  const stale = count("SELECT count(*) AS n FROM memory_entries WHERE project_id = ? AND lifecycle_status = 'stale'");

  const lines = [`ProjectBrain: shared project memory for ${ctx.projectName}.`];
  const language = recordLanguageInstruction(getRecordLanguage(ctx));
  if (language !== null) lines.push(language);
  if (rules.length > 0) {
    lines.push('Mandatory rules (binding):', ...rules.map((r) => `- ${formatRef('rule', r.id)}${r.scope ? ` (${r.scope})` : ''}: ${oneLine(r.text, Number.POSITIVE_INFINITY)}`));
  }
  if (inProgress.length > 0) lines.push(`In progress: ${inProgress.map((t) => `${formatRef('task', t.id)} ${oneLine(t.title, 80)}`).join('; ')}`);
  if (blocking.length > 0) lines.push(`Blocking questions: ${blocking.map((q) => `${formatRef('question', q.id)} ${oneLine(q.text, 120)}`).join('; ')}`);
  if (pending > 0) lines.push(`${pending} proposal(s) wait for human approval (not active).`);
  if (stale > 0 || freshness.newlyStale.length > 0) lines.push(`${stale} memory entr${stale === 1 ? 'y is' : 'ies are'} stale.`);
  // A project whose plan was imported keeps its phases here; agents that work phase by phase in
  // the project's own files would otherwise never tell ProjectBrain a phase started or finished.
  const imported = count("SELECT count(*) AS n FROM import_items WHERE project_id = ? AND kind = 'phase'");
  if (imported > 0) {
    lines.push(
      `This project's plan is kept as ${imported} phase${imported === 1 ? '' : 's'} in ProjectBrain (keys such as those in its phase files). When you start, finish or add a phase, report it with pb_request_approval type "phase" (key, state; a name for a new phase); it changes once a person approves it.`,
    );
    const untracked = untrackedPhaseFiles(ctx);
    if (untracked.length > 0) {
      const shown = untracked.slice(0, 8).map((f) => f.path);
      const more = untracked.length > shown.length ? ` and ${untracked.length - shown.length} more` : '';
      lines.push(`Phase files not in ProjectBrain yet: ${shown.join(', ')}${more}. Report each with pb_request_approval type "phase".`);
    }
    // Tasks made before the import often carry a phase key in their title but no phase, so the
    // phase's progress and the task board tell different stories.
    const unlinked = unlinkedPhaseTasks(ctx);
    if (unlinked.length > 0) {
      const shown = unlinked.slice(0, 8).map((u) => `${u.task} -> ${u.phase} (${u.key})`);
      const more = unlinked.length > shown.length ? ` and ${unlinked.length - shown.length} more` : '';
      lines.push(`Tasks named after a phase but not linked to it: ${shown.join(', ')}${more}. If that is right, link each with pb_task update phase_id.`);
    }
  }
  lines.push('Ask the person questions with pb_question (action "open") so they show in the dashboard, not only in the chat.');
  lines.push(fillFirst(ctx) ?? '', KEEP_RECORDS);
  lines.push('Before working on a task, call pb_get_context with its task_id. Propose decisions with pb_decision; leave a handoff note with pb_task when you stop.');
  return `${lines.filter(Boolean).join('\n')}\n`;
}
