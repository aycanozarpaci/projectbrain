import { asc, eq } from 'drizzle-orm';
import { tables, verifyJournal } from '@projectbrain/db';
import { ExportInput, parseInput, type ExportSnapshot } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { handoffView } from './handoff.js';
import { listPhases } from './phases.js';
import { listApprovals, listDecisions, listMemory, listRules } from './queries.js';
import { listQuestions } from './questions.js';
import { dependencyMap } from './tasks.js';
import { evidenceView, taskView } from './views.js';

/**
 * A readable, diffable snapshot for backup and review (PROJECT_SPEC "Storage"). Everything is
 * ordered by id, so two exports of an unchanged project differ only in `exportedAt`. It is not
 * an import or sync format.
 */
export function exportSnapshot(ctx: ProjectContext, input: unknown = {}): ExportSnapshot {
  const { includeEvents } = parseInput(ExportInput, input);
  const db = ctx.db;
  const p = ctx.projectId;
  const project = db.select().from(tables.projects).where(eq(tables.projects.id, p)).get()!;
  const journal = verifyJournal(db, p);

  const map = dependencyMap(db, p);
  const evidence = db.select().from(tables.taskEvidence).where(eq(tables.taskEvidence.projectId, p)).orderBy(asc(tables.taskEvidence.id)).all();
  const tasks = db
    .select()
    .from(tables.tasks)
    .where(eq(tables.tasks.projectId, p))
    .orderBy(asc(tables.tasks.id))
    .all()
    .map((r) => ({ ...taskView(r, map.get(r.id)), evidence: evidence.filter((e) => e.taskId === r.id).map((e) => evidenceView(e, r.evidenceRound)) }));

  const snapshot: ExportSnapshot = {
    format: 'projectbrain-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    project: { name: project.name, createdAt: project.createdAt },
    journal: { events: journal.events, headHash: journal.events === 0 ? null : project.journalHeadHash, intact: journal.ok },
    phases: listPhases(ctx),
    tasks,
    questions: listQuestions(ctx, { includeClosed: true }),
    decisions: listDecisions(ctx, 'all'),
    rules: listRules(ctx, 'all'),
    memory: listMemory(ctx, 'all'),
    approvals: listApprovals(ctx, ['pending', 'approved', 'rejected', 'withdrawn']),
    handoffNotes: db.select().from(tables.handoffNotes).where(eq(tables.handoffNotes.projectId, p)).orderBy(asc(tables.handoffNotes.id)).all().map(handoffView),
  };
  if (includeEvents) {
    snapshot.events = db
      .select()
      .from(tables.events)
      .where(eq(tables.events.projectId, p))
      .orderBy(asc(tables.events.seq))
      .all()
      .map((e) => ({ seq: e.seq, type: e.type, actor: e.actor, payload: JSON.parse(e.payload) as unknown, createdAt: e.createdAt, hash: e.hash }));
  }
  return snapshot;
}

const esc = (s: string) => s.replace(/\r?\n/g, ' ').trim();

/** Markdown rendering of a snapshot, for people. */
export function renderExportMarkdown(s: ExportSnapshot): string {
  const out: string[] = [`# ${s.project.name}: ProjectBrain export`, '', `Exported ${s.exportedAt}. Journal: ${s.journal.events} events, ${s.journal.intact ? 'intact' : 'BROKEN'}.`, ''];
  const section = (title: string, lines: string[]) => {
    const body = [...lines];
    while (body.length > 0 && body[body.length - 1] === '') body.pop();
    out.push(`## ${title}`, '', ...(body.length > 0 ? body : ['_None._']), '');
  };
  const active = (x: { status: string }) => x.status === 'active' || x.status === 'stale';

  section('Rules', s.rules.filter(active).map((r) => `- **${r.ref}** (${r.severity}${r.scope ? `, ${r.scope}` : ''}): ${esc(r.text)}`));
  section('Decisions', s.decisions.filter(active).flatMap((d) => [`### ${d.ref} ${esc(d.title)}`, '', esc(d.decision), ...(d.context ? ['', `Context: ${esc(d.context)}`] : []), ...(d.consequences ? ['', `Consequences: ${esc(d.consequences)}`] : []), '']));
  const byPhase = new Map<string | null, typeof s.tasks>();
  for (const t of s.tasks) byPhase.set(t.phase, [...(byPhase.get(t.phase) ?? []), t]);
  const taskLines = (ts: typeof s.tasks) =>
    ts.flatMap((t) => [
      `- [${t.status === 'done' ? 'x' : ' '}] **${t.ref}** ${esc(t.title)} _(${t.status}${t.requiresReview ? ', review required' : ''}${t.dependsOn.length ? `, after ${t.dependsOn.join(', ')}` : ''})_`,
      ...t.acceptanceCriteria.map((c, i) => `  - ${i + 1}. ${esc(c)}`),
      ...t.evidence.filter((e) => e.current).map((e) => `  - evidence ${e.ref} (${e.kind}, ${e.createdBy}): ${esc(e.summary)}`),
    ]);
  const phaseLines: string[] = [];
  for (const ph of s.phases) phaseLines.push(`### ${ph.ref} ${esc(ph.name)} (${ph.status}${ph.requiresReview ? ', review required' : ''})`, '', ...taskLines(byPhase.get(ph.ref) ?? []), '');
  if (byPhase.has(null)) phaseLines.push(...(s.phases.length > 0 ? ['### Without a phase', ''] : []), ...taskLines(byPhase.get(null)!), '');
  section('Tasks', phaseLines);
  section('Open questions', s.questions.filter((q) => q.status === 'open').map((q) => `- **${q.ref}**${q.blocking ? ' (blocking)' : ''}${q.task ? ` [${q.task}]` : ''}: ${esc(q.text)}`));
  section('Memory', s.memory.filter(active).map((m) => `- **${m.ref}** ${esc(m.summary)}${m.status === 'stale' ? ' _(stale)_' : ''}`));
  section('Pending approvals', s.approvals.filter((a) => a.status === 'pending').map((a) => `- **${a.ref}** ${esc(a.summary)} (requested by ${a.requestedBy})`));
  section('Handoff notes', s.handoffNotes.slice(-20).map((n) => `- **${n.ref}** ${n.author}, ${n.createdAt}${n.task ? ` (${n.task})` : ''}: ${esc(n.text)}`));
  return `${out.join('\n').trimEnd()}\n`;
}
