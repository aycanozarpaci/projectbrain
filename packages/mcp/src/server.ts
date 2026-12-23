import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RootsListChangedNotificationSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  addDependencies,
  addHandoff,
  addQuestion,
  addTask,
  answerQuestion,
  atomically,
  editTask,
  estimateTokens,
  fillFirst,
  getContext,
  KEEP_RECORDS,
  getQuestion,
  getStatus,
  getTask,
  getTaskDetail,
  listApprovals,
  listDecisions,
  listMemory,
  listQuestions,
  listPhases,
  moveTask,
  nextWork,
  openProject,
  proposeDecision,
  proposeImportFile,
  proposePhase,
  proposeMemory,
  proposeRule,
  recordAnswerTokens,
  recordContextDelivery,
  recordSession,
  removeDependencies,
  search,
  submitEvidence,
  markAnswersRead,
  takeAnswers,
  type ProjectContext,
  getRecordLanguage,
  recordLanguageInstruction,
} from '@projectbrain/core';
import {
  CONTEXT_SECTIONS,
  EVIDENCE_KINDS,
  MEMORY_KINDS,
  parseRef,
  PbError,
  PHASE_STATES,
  RULE_SEVERITIES,
  SEARCH_TYPES,
  TASK_STATUSES,
  isPbError,
  type RefEntity,
} from '@projectbrain/shared';
import { z } from 'zod';

/**
 * The agent-facing MCP server. It can read everything and propose anything, but it cannot
 * approve, reject or archive: it does not import `@projectbrain/core/trusted` (a boundary test
 * enforces this), and no tool accepts such an action.
 */

export const SERVER_NAME = 'projectbrain';
export const SERVER_VERSION = '1.1.2';

export interface ServerOptions {
  /** Directory inside the project; the project root is found by walking up. */
  root: string;
  /** Agent name from configuration, e.g. "claude-code". Falls back to the MCP client's name. */
  agent?: string;
  /** True once a newer ProjectBrain is on disk than the one this server runs (see core watchCode). */
  outdated?: () => boolean;
}

/** Longest "wait" of pb_question. Clients commonly give up on a call after 60 seconds. */
export const WAIT_MAX_SECONDS = 50;
const WAIT_STEP_MS = 1000;

/** Added to every answer once the server is older than the installed ProjectBrain. */
export const OUTDATED_NOTE =
  'Note for the person: ProjectBrain was updated on this machine after this server started, so this session still uses the old version. Restart the session, or reconnect the "projectbrain" server (in Claude Code: /mcp), to load the new one.';

const NOT_APPROVABLE =
  'It stays inactive until a person approves it: with `projectbrain review` in their terminal or in the dashboard that `projectbrain ui` opens for them. Agents cannot approve anything.';

function sanitizeAgent(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const s = name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return s === '' ? undefined : s;
}

function ok(data: unknown, text?: string): CallToolResult {
  const structured = (data !== null && typeof data === 'object' && !Array.isArray(data) ? data : { result: data }) as Record<string, unknown>;
  return { content: [{ type: 'text', text: text ?? JSON.stringify(data, null, 2) }], structuredContent: structured };
}

const tokensOf = (content: CallToolResult['content']) => content.reduce((n, c) => n + (c.type === 'text' ? estimateTokens(c.text) : 0), 0);

function fail(err: unknown): CallToolResult {
  const error = isPbError(err)
    ? err.toJSON()
    : { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) };
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error }, null, 2) }], structuredContent: { error } };
}

function need<T>(value: T | undefined, field: string, action: string): T {
  if (value === undefined) throw new PbError('VALIDATION', `"${field}" is required for action "${action}"`);
  return value;
}

const ref = (input: string, entity: RefEntity) => parseRef(input, entity).id;

const refString = (example: string) => z.string().describe(`reference such as ${example}`);

/** Every tool accepts this, so an agent can say which project it means and be refused otherwise. */
const PROJECT_ARG = {
  project: z
    .string()
    .optional()
    .describe('the ProjectBrain project you mean (its name or uid, as given in your instructions); a mismatch is refused so you never change another project'),
};

const caseless = process.platform === 'win32' || process.platform === 'darwin';
const norm = (p: string) => {
  const r = resolve(p);
  return caseless ? r.toLowerCase() : r;
};

/** True when `child` is `parent` or lies inside it. */
function inside(child: string, parent: string): boolean {
  const rel = relative(norm(parent), norm(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** A workspace root and the project overlap when either contains the other. */
export const overlaps = (a: string, b: string): boolean => inside(a, b) || inside(b, a);

function rootPath(uri: string): string | null {
  if (!uri.startsWith('file:')) return null;
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

/** Reads name and uid for the server instructions; null before `projectbrain init`, 'foreign' for a database no person here accepted. */
function peekProject(start: string): { root: string; name: string; uid: string; language: string | null; first: string | null } | 'foreign' | 'newer' | null {
  try {
    const c = openProject(start);
    try {
      return { root: c.root, name: c.projectName, uid: c.uid, language: getRecordLanguage(c), first: fillFirst(c) };
    } finally {
      c.close();
    }
  } catch (err) {
    if (isPbError(err) && err.code === 'DATABASE_NEWER') return 'newer';
    return isPbError(err) && err.code === 'FOREIGN_DATABASE' ? 'foreign' : null;
  }
}

function instructionsFor(start: string): string {
  const p = peekProject(start);
  if (p === null) {
    return `ProjectBrain server for ${resolve(start).replace(/\\/g, '/')}. There is no ProjectBrain project there yet; a person creates it with "projectbrain init".`;
  }
  if (p === 'newer') {
    return `ProjectBrain server for ${resolve(start).replace(/\\/g, '/')}. The ProjectBrain database there was made by a newer version. Ask the person to update ProjectBrain and restart the session.`;
  }
  if (p === 'foreign') {
    return `ProjectBrain server for ${resolve(start).replace(/\\/g, '/')}. The ProjectBrain database there was not created on this computer, so it is not used. Ask the person to check it with "projectbrain projects add" in a terminal.`;
  }
  return [
    `ProjectBrain server for the project "${p.name}" at ${p.root.replace(/\\/g, '/')} (uid ${p.uid}).`,
    `Use it only for work in that repository and pass project: "${p.name}" in tool calls; a call for another project is refused with PROJECT_MISMATCH.`,
    'Call pb_get_context before you start work. Proposals stay inactive until a person approves them in a terminal; agents cannot approve anything.',
    KEEP_RECORDS,
    p.first ?? '',
    'If the project keeps its plan as phases here, report starting, finishing or adding a phase with pb_request_approval type "phase", and ask the person questions with pb_question so they show in the dashboard.',
    recordLanguageInstruction(p.language) ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function createServer(opts: ServerOptions): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: instructionsFor(opts.root) });
  let ctx: ProjectContext | undefined;
  let sessionRecorded = false;
  /** Files this session was already credited for; see measureSavings in core. */
  const counted = new Set<string>();
  /** The answers of pb_get_context, whose text is recorded with its own measurement. */
  const contexts = new WeakSet<CallToolResult>();
  let rootsCache: Promise<string[] | null> | undefined;

  const actor = (): string => {
    const name = sanitizeAgent(opts.agent) ?? sanitizeAgent(server.server.getClientVersion()?.name) ?? 'unknown';
    return `agent:${name}`;
  };

  /** Opens the project lazily so the server starts even before `projectbrain init`. */
  const project = (): ProjectContext => (ctx ??= openProject(opts.root));

  const recordSessionOnce = (c: ProjectContext) => {
    if (sessionRecorded) return;
    sessionRecorded = true;
    const client = server.server.getClientVersion();
    recordSession(c, actor(), client ? `${client.name}@${client.version}` : null);
  };

  /** The client's workspace roots as paths, or null when it does not report them. */
  const clientRoots = (): Promise<string[] | null> => {
    if (server.server.getClientCapabilities()?.roots === undefined) return Promise.resolve(null);
    rootsCache ??= server.server.listRoots(undefined, { timeout: 3000 }).then(
      (r) => r.roots.map((x) => rootPath(x.uri)).filter((x): x is string => x !== null),
      () => null,
    );
    return rootsCache;
  };
  server.server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
    rootsCache = undefined;
  });

  /** Refuses calls meant for another project, before anything is read or written. */
  const guard = async (args: unknown, c: ProjectContext): Promise<void> => {
    const requested = (args as { project?: unknown } | undefined)?.project;
    if (typeof requested === 'string' && requested.trim() !== '') {
      const w = requested.trim().toLowerCase();
      if (w !== c.projectName.toLowerCase() && w !== c.uid) {
        throw new PbError(
          'PROJECT_MISMATCH',
          `this ProjectBrain server belongs to the project "${c.projectName}" (${c.root}), not "${requested}". Nothing was read or changed; use the projectbrain server of the repository you work in.`,
          { project: c.projectName, root: c.root, requested },
        );
      }
    }
    const roots = await clientRoots();
    if (roots !== null && roots.length > 0 && !roots.some((r) => overlaps(r, c.root))) {
      throw new PbError(
        'PROJECT_MISMATCH',
        `this ProjectBrain server belongs to the project "${c.projectName}" (${c.root}), but your workspace is ${roots.join(', ')}. Nothing was read or changed; register ProjectBrain for the repository you work in.`,
        { project: c.projectName, root: c.root, workspaceRoots: roots },
      );
    }
  };

  const run =
    <A>(fn: (args: A, c: ProjectContext, signal?: AbortSignal) => CallToolResult | Promise<CallToolResult>) =>
    async (args: A, extra?: { signal?: AbortSignal }): Promise<CallToolResult> => {
      try {
        const c = project();
        await guard(args, c);
        recordSessionOnce(c);
        const result = await fn(args, c, extra?.signal);
        // A short tag so a transcript always shows which project answered.
        const tags: CallToolResult['content'] = [{ type: 'text', text: `[ProjectBrain project: ${c.projectName}]` }];
        // Answers the person gave since this agent's last call travel with whatever it asked for.
        for (const q of takeAnswers(c, actor())) tags.push({ type: 'text', text: `The person answered ${q.ref}${q.task ? ` (${q.task})` : ''}.\nQuestion: ${q.text}\nAnswer: ${q.answer ?? ''}` });
        if (opts.outdated?.()) tags.push({ type: 'text', text: OUTDATED_NOTE });
        // A failed write must not cost the agent its answer.
        try {
          recordAnswerTokens(c, actor(), tokensOf(contexts.has(result) ? tags : [...result.content, ...tags]));
        } catch {
          /* the answer is still returned */
        }
        return { ...result, content: [...result.content, ...tags] };
      } catch (err) {
        return fail(err);
      }
    };

  server.registerTool(
    'pb_get_context',
    {
      title: 'Get project context',
      description:
        'Call this before working. Returns mandatory rules (binding), the task with its acceptance criteria, open blockers, approved decisions, handoff notes, open questions and relevant memory, fitted to a token budget. Mandatory rules are never left out. Entries marked stale may be outdated.',
      inputSchema: {
        ...PROJECT_ARG,
        task_id: refString('T-3').optional().describe('the task you are working on, e.g. T-3'),
        max_tokens: z.number().int().min(256).max(100000).optional().describe('approximate budget, default 4000'),
        sections: z.array(z.enum(CONTEXT_SECTIONS)).min(1).optional().describe('optional sections to include; rules and the task are always included'),
      },
    },
    run((a: { task_id?: string; max_tokens?: number; sections?: Array<(typeof CONTEXT_SECTIONS)[number]> }, c) => {
      const result = getContext(c, {
        taskId: a.task_id === undefined ? undefined : ref(a.task_id, 'task'),
        maxTokens: a.max_tokens,
        sections: a.sections,
      }, { counted });
      // Real agent use feeds the token-savings totals; a failed write must not cost the agent its context.
      try {
        recordContextDelivery(c, actor(), result);
      } catch {
        /* the context is still returned */
      }
      const answer = ok(result, result.markdown);
      contexts.add(answer);
      return answer;
    }),
  );

  server.registerTool(
    'pb_get_status',
    {
      title: 'Get project status',
      description:
        'Project summary: detected stack, memory freshness, task counts, what to work on next (in progress, in review, ready with dependencies done, waiting on dependencies, blocked), phases, open and blocking questions, pending approvals, and whether the event journal is intact.',
      inputSchema: { ...PROJECT_ARG },
    },
    run((_a: { project?: string }, c) =>
      ok({
        ...getStatus(c),
        next: (() => {
          const n = nextWork(c);
          return { ...n, ready: n.ready.slice(0, 10), waiting: n.waiting.slice(0, 10) };
        })(),
        phases: listPhases(c).map((ph) => ({ ref: ph.ref, name: ph.name, status: ph.status, requiresReview: ph.requiresReview })),
        pendingApprovals: listApprovals(c).map((x) => ({ ref: x.ref, summary: x.summary, requestedBy: x.requestedBy })),
      }),
    ),
  );

  server.registerTool(
    'pb_task',
    {
      title: 'Create, start, update, record evidence for or finish a task',
      description:
        'Actions: "create" (title, optional description, acceptance_criteria, ready, phase_id, depends_on, requires_review); "start" (task_id, expected_version) moves it to in_progress once its dependencies are done; "update" (task_id; expected_version for any change except a note; status, title, description, acceptance_criteria, phase_id, add_depends_on, remove_depends_on, requires_review, note); "submit_evidence" (task_id, kind, summary, optional details and criteria numbers it covers; omitted = all) records what you did to meet the acceptance criteria while the task is in_progress; "finish" (task_id, expected_version, optional note) needs acceptance criteria, evidence for every criterion, finished dependencies and no open blocking question; it moves the task to done. With review=true, or when the task requires a person\'s review, it moves to in_review instead and puts a review request in the person\'s queue; only a person can approve it. Use review=true when the work is finished but a person still has to check it (for example on the live system). A task in review that does not require review is still yours: "finish" without review=true marks it done (the request is withdrawn) and "start" takes it back. Changing acceptance criteria starts a new evidence round. Every call is applied completely or not at all. On VERSION_CONFLICT re-read the task; on GATE_FAILED read error.details.unmet.',
      inputSchema: {
        ...PROJECT_ARG,
        action: z.enum(['create', 'start', 'update', 'submit_evidence', 'finish']),
        task_id: refString('T-3').optional(),
        expected_version: z.number().int().min(0).optional().describe('the version you read; required for changes'),
        title: z.string().optional(),
        description: z.string().optional(),
        acceptance_criteria: z.array(z.string()).optional(),
        status: z.enum(TASK_STATUSES).optional().describe('for "update": new status'),
        note: z.string().optional().describe('handoff note for the next session'),
        review: z.boolean().optional().describe('for "finish": ask a person to review it instead of marking it done; the request shows in their queue'),
        ready: z.boolean().optional().describe('for "create": create as ready instead of backlog'),
        phase_id: refString('P-1').nullable().optional().describe('phase to put the task in; null (update) takes it out'),
        depends_on: z.array(refString('T-1')).optional().describe('for "create": tasks that must be done first'),
        add_depends_on: z.array(refString('T-1')).optional(),
        remove_depends_on: z.array(refString('T-1')).optional(),
        requires_review: z.literal(true).optional().describe('require a person\'s review before done; only a person can remove this'),
        kind: z.enum(EVIDENCE_KINDS).optional().describe('for "submit_evidence"'),
        summary: z.string().optional().describe('for "submit_evidence": what was done or shown, e.g. "pnpm test: 42 passed"'),
        details: z.string().optional().describe('for "submit_evidence": output excerpt, commit hash or file list'),
        criteria: z.array(z.number().int().min(1)).optional().describe('for "submit_evidence": 1-based acceptance criteria covered'),
      },
    },
    run(
      (
        a: {
          action: 'create' | 'start' | 'update' | 'submit_evidence' | 'finish';
          task_id?: string;
          expected_version?: number;
          title?: string;
          description?: string;
          acceptance_criteria?: string[];
          status?: (typeof TASK_STATUSES)[number];
          note?: string;
          review?: boolean;
          ready?: boolean;
          phase_id?: string | null;
          depends_on?: string[];
          add_depends_on?: string[];
          remove_depends_on?: string[];
          requires_review?: true;
          kind?: (typeof EVIDENCE_KINDS)[number];
          summary?: string;
          details?: string;
          criteria?: number[];
        },
        c,
      ) => atomically(c, () => {
        const who = actor();
        const taskIds = (refs: string[] | undefined) => (refs ?? []).map((r) => ref(r, 'task'));
        const phaseId = a.phase_id === undefined ? undefined : a.phase_id === null ? null : ref(a.phase_id, 'phase');
        if (a.action === 'create') {
          const task = addTask(
            c,
            {
              title: need(a.title, 'title', 'create'),
              description: a.description,
              acceptanceCriteria: a.acceptance_criteria ?? [],
              status: a.ready ? 'ready' : 'backlog',
              phaseId: phaseId ?? undefined,
              dependsOn: taskIds(a.depends_on),
              requiresReview: a.requires_review,
            },
            who,
          );
          return ok(task);
        }
        const id = ref(need(a.task_id, 'task_id', a.action), 'task');
        const note = () => (a.note !== undefined && a.note.trim() !== '' ? addHandoff(c, { text: a.note, taskId: id }, who) : null);
        if (a.action === 'start') {
          const task = moveTask(c, id, 'in_progress', need(a.expected_version, 'expected_version', 'start'), who);
          return ok({ task, handoff: note() });
        }
        if (a.action === 'submit_evidence') {
          const evidence = submitEvidence(
            c,
            id,
            { kind: need(a.kind, 'kind', 'submit_evidence'), summary: need(a.summary, 'summary', 'submit_evidence'), details: a.details, criteria: a.criteria },
            who,
          );
          return ok({ evidence, gate: getTaskDetail(c, id).gate });
        }
        if (a.action === 'finish') {
          const current = getTask(c, id);
          const to = a.review || current.requiresReview ? 'in_review' : 'done';
          const task = moveTask(c, id, to, need(a.expected_version, 'expected_version', 'finish'), who);
          const detail = getTaskDetail(c, id);
          return ok({
            task,
            pendingReview: detail.pendingReview,
            message: detail.pendingReview ? `${task.ref} waits for a person's review (${detail.pendingReview}); you cannot complete it yourself.` : undefined,
            handoff: note(),
          });
        }
        // update
        let task = getTask(c, id);
        const edits = { title: a.title, description: a.description, acceptanceCriteria: a.acceptance_criteria, phaseId, requiresReview: a.requires_review };
        const hasEdits = Object.values(edits).some((v) => v !== undefined);
        const adding = taskIds(a.add_depends_on);
        const removing = taskIds(a.remove_depends_on);
        const changes = hasEdits || a.status !== undefined || adding.length > 0 || removing.length > 0;
        if (changes) {
          let version = need(a.expected_version, 'expected_version', 'update');
          if (adding.length > 0) version = (task = addDependencies(c, id, adding, version, who)).version;
          if (removing.length > 0) version = (task = removeDependencies(c, id, removing, version, who)).version;
          if (hasEdits) version = (task = editTask(c, id, edits, version, who)).version;
          if (a.status !== undefined) task = moveTask(c, id, a.status, version, who);
        }
        const handoff = note();
        if (!changes && handoff === null) {
          throw new PbError('VALIDATION', 'nothing to update: pass status, title, description, acceptance_criteria, phase_id, add_depends_on, remove_depends_on, requires_review or note');
        }
        return ok({ task, handoff });
      }),
    ),
  );

  server.registerTool(
    'pb_memory',
    {
      title: 'Propose, search or check project memory',
      description: `Actions: "propose" (kind, summary, optional key and source_path; a file whose later change marks the entry stale) ${NOT_APPROVABLE} "search" (query, optional types, include_inactive, limit) does full-text search over memory, decisions, rules, tasks, questions and handoff notes. "check_stale" re-checks sources and lists stale entries.`,
      inputSchema: {
        ...PROJECT_ARG,
        action: z.enum(['propose', 'search', 'check_stale']),
        kind: z.enum(MEMORY_KINDS).optional(),
        summary: z.string().optional(),
        key: z.string().optional(),
        source_path: z.string().optional().describe('repository-relative file that backs the entry'),
        query: z.string().optional(),
        types: z.array(z.enum(SEARCH_TYPES)).optional(),
        include_inactive: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    run(
      (
        a: {
          action: 'propose' | 'search' | 'check_stale';
          kind?: (typeof MEMORY_KINDS)[number];
          summary?: string;
          key?: string;
          source_path?: string;
          query?: string;
          types?: Array<(typeof SEARCH_TYPES)[number]>;
          include_inactive?: boolean;
          limit?: number;
        },
        c,
      ) => {
        if (a.action === 'propose') {
          return ok(
            proposeMemory(c, { kind: need(a.kind, 'kind', 'propose'), summary: need(a.summary, 'summary', 'propose'), key: a.key, sourcePath: a.source_path }, actor()),
          );
        }
        if (a.action === 'search') {
          const hits = search(c, { query: need(a.query, 'query', 'search'), types: a.types, includeInactive: a.include_inactive ?? false, limit: a.limit ?? 10 });
          return ok({ hits });
        }
        const status = getStatus(c);
        return ok({ freshness: status.freshness, stale: listMemory(c, ['stale']) });
      },
    ),
  );

  server.registerTool(
    'pb_decision',
    {
      title: 'Propose or list decisions',
      description: `Actions: "propose" (title, decision, optional context, consequences, supersedes such as D-1) records an architecture or product decision. ${NOT_APPROVABLE} "list" returns active decisions (include_inactive for all).`,
      inputSchema: {
        ...PROJECT_ARG,
        action: z.enum(['propose', 'list']),
        title: z.string().optional(),
        decision: z.string().optional(),
        context: z.string().optional(),
        consequences: z.string().optional(),
        supersedes: refString('D-1').optional(),
        include_inactive: z.boolean().optional(),
      },
    },
    run(
      (
        a: { action: 'propose' | 'list'; title?: string; decision?: string; context?: string; consequences?: string; supersedes?: string; include_inactive?: boolean },
        c,
      ) => {
        if (a.action === 'list') return ok({ decisions: listDecisions(c, a.include_inactive ? 'all' : ['active', 'stale']) });
        return ok(
          proposeDecision(
            c,
            {
              title: need(a.title, 'title', 'propose'),
              decision: need(a.decision, 'decision', 'propose'),
              context: a.context,
              consequences: a.consequences,
              supersedes: a.supersedes === undefined ? undefined : ref(a.supersedes, 'decision'),
            },
            actor(),
          ),
        );
      },
    ),
  );

  server.registerTool(
    'pb_question',
    {
      title: 'Open, answer or list questions',
      description:
        `Actions: "open" (text, optional blocking, task_id) records an unresolved question; "wait" (question_id, optional wait_seconds up to ${WAIT_MAX_SECONDS}) waits for the person to answer it in the ProjectBrain dashboard or a terminal; "answer" (question_id, answer, expected_version) records an answer the person gave you here (an answer the person gave in ProjectBrain cannot be changed; to change one of yours pass expected_version); "list" returns open questions (include_closed for all). When a wait returns answered: false, wait again or go on with other work: the person's answer is added to your next ProjectBrain call either way.`,
      inputSchema: {
        ...PROJECT_ARG,
        action: z.enum(['open', 'wait', 'answer', 'list']),
        question_id: refString('Q-1').optional(),
        text: z.string().optional(),
        blocking: z.boolean().optional(),
        task_id: refString('T-3').optional(),
        answer: z.string().optional(),
        expected_version: z.number().int().min(0).optional(),
        include_closed: z.boolean().optional(),
        wait_seconds: z.number().int().min(1).max(WAIT_MAX_SECONDS).optional().describe('default 45'),
      },
    },
    run(
      async (
        a: {
          action: 'open' | 'wait' | 'answer' | 'list';
          question_id?: string;
          text?: string;
          blocking?: boolean;
          task_id?: string;
          answer?: string;
          expected_version?: number;
          include_closed?: boolean;
          wait_seconds?: number;
        },
        c,
        signal,
      ) => {
        if (a.action === 'list') return ok({ questions: listQuestions(c, { includeClosed: a.include_closed ?? false }) });
        if (a.action === 'open') {
          return ok(
            addQuestion(
              c,
              { text: need(a.text, 'text', 'open'), blocking: a.blocking ?? false, taskId: a.task_id === undefined ? undefined : ref(a.task_id, 'task') },
              actor(),
            ),
          );
        }
        if (a.action === 'wait') {
          const waited = ref(need(a.question_id, 'question_id', 'wait'), 'question');
          const until = Date.now() + (a.wait_seconds ?? 45) * 1000;
          let question = getQuestion(c, waited);
          while (question.status === 'open' && Date.now() < until && signal?.aborted !== true) {
            await new Promise((done) => setTimeout(done, Math.min(WAIT_STEP_MS, Math.max(0, until - Date.now()))));
            question = getQuestion(c, waited);
          }
          if (question.status === 'answered' && signal?.aborted !== true) markAnswersRead(c, [question], actor());
          return ok({ answered: question.status === 'answered', question });
        }
        const id = ref(need(a.question_id, 'question_id', 'answer'), 'question');
        const answer = { answer: need(a.answer, 'answer', 'answer') };
        const question = getQuestion(c, id);
        // A first answer needs no version. Replacing one does, so that nobody overwrites an answer unseen.
        const mine = question.status === 'answered' && question.answeredBy?.startsWith('agent:') === true;
        const version = mine ? need(a.expected_version, 'expected_version', 'answer') : (a.expected_version ?? question.version);
        return ok(answerQuestion(c, id, answer, version, actor()));
      },
    ),
  );

  server.registerTool(
    'pb_request_approval',
    {
      title: 'Request human approval for a rule, decision, memory entry, import package or phase report',
      description: `Creates a pending proposal. type "rule": text, optional severity (mandatory|advisory), scope. type "decision": title, decision, optional context, consequences, supersedes. type "memory": kind, summary, optional key, source_path. type "import": file, a JSON package inside the repository that you wrote from the project's own plan files, {title, phases:[{key, name, state: planned|in_progress|waiting|on_hold|to_verify|done, stateNote?, description?, source?, tasks:[{title, status?}]}], decisions:[{key, title, decision, context?, phase?, source?}], questions:[{key, text, answer?, blocking?, phase?, source?}]}; keys such as "F44" make a later import update instead of duplicate. type "phase": report one phase after the plan was imported, when you start, finish or add it: key (as in its phase file, e.g. "F74"), state, optional name (required for a new key), state_note (what it waits for), description, source_path (its phase file), tasks [{title, status?}]; fields left out keep the phase's current values, a task without status keeps its status. A task that requires review and is reported done goes to the person's review instead; one with an open dependency or blocking question keeps its status. ${NOT_APPROVABLE} This tool can only create requests, never resolve them.`,
      inputSchema: {
        ...PROJECT_ARG,
        type: z.enum(['rule', 'decision', 'memory', 'import', 'phase']),
        file: z.string().optional(),
        name: z.string().optional(),
        state: z.enum(PHASE_STATES).optional(),
        state_note: z.string().optional(),
        description: z.string().optional(),
        tasks: z.array(z.object({ title: z.string(), status: z.enum(['backlog', 'ready', 'in_progress', 'blocked', 'done']).optional(), key: z.string().optional() })).optional(),
        text: z.string().optional(),
        severity: z.enum(RULE_SEVERITIES).optional(),
        scope: z.string().optional(),
        title: z.string().optional(),
        decision: z.string().optional(),
        context: z.string().optional(),
        consequences: z.string().optional(),
        supersedes: refString('D-1').optional(),
        kind: z.enum(MEMORY_KINDS).optional(),
        summary: z.string().optional(),
        key: z.string().optional(),
        source_path: z.string().optional(),
      },
    },
    run(
      (
        a: {
          type: 'rule' | 'decision' | 'memory' | 'import' | 'phase';
          file?: string;
          name?: string;
          state?: (typeof PHASE_STATES)[number];
          state_note?: string;
          description?: string;
          tasks?: { title: string; status?: 'backlog' | 'ready' | 'in_progress' | 'blocked' | 'done' | undefined; key?: string | undefined }[];
          text?: string;
          severity?: (typeof RULE_SEVERITIES)[number];
          scope?: string;
          title?: string;
          decision?: string;
          context?: string;
          consequences?: string;
          supersedes?: string;
          kind?: (typeof MEMORY_KINDS)[number];
          summary?: string;
          key?: string;
          source_path?: string;
        },
        c,
      ) => {
        const who = actor();
        switch (a.type) {
          case 'rule':
            return ok(proposeRule(c, { text: need(a.text, 'text', 'rule'), severity: a.severity ?? 'mandatory', scope: a.scope }, who));
          case 'decision':
            return ok(
              proposeDecision(
                c,
                {
                  title: need(a.title, 'title', 'decision'),
                  decision: need(a.decision, 'decision', 'decision'),
                  context: a.context,
                  consequences: a.consequences,
                  supersedes: a.supersedes === undefined ? undefined : ref(a.supersedes, 'decision'),
                },
                who,
              ),
            );
          case 'memory':
            return ok(proposeMemory(c, { kind: need(a.kind, 'kind', 'memory'), summary: need(a.summary, 'summary', 'memory'), key: a.key, sourcePath: a.source_path }, who));
          case 'import':
            return ok(proposeImportFile(c, need(a.file, 'file', 'import'), who));
          case 'phase':
            return ok(
              proposePhase(
                c,
                {
                  key: need(a.key, 'key', 'phase'),
                  name: a.name,
                  state: need(a.state, 'state', 'phase'),
                  stateNote: a.state_note,
                  description: a.description,
                  source: a.source_path,
                  tasks: a.tasks,
                },
                who,
              ),
            );
        }
      },
    ),
  );

  const close = server.close.bind(server);
  server.close = async () => {
    await close();
    ctx?.close();
    ctx = undefined;
  };
  return server;
}
