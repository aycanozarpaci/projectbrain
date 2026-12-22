import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { tables } from '@projectbrain/db';
import {
  TASK_STATUSES,
  type ApprovalStatus,
  type ApprovalTarget,
  type ApprovalView,
  type DecisionView,
  type HandoffView,
  type LifecycleStatus,
  type MemoryKind,
  type MemoryView,
  type QuestionStatus,
  type QuestionView,
  type RuleSeverity,
  type RuleView,
  type TaskView,
} from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { handoffView } from './handoff.js';
import { eventView, type EventView } from './queries.js';
import { dependencyMap } from './tasks.js';
import { approvalView, decisionView, memoryView, questionView, ruleView, taskView } from './views.js';

/**
 * Lists a page at a time, for screens that must cost the same with 50 records or 50,000: the
 * filter and the page run in SQLite, and only the rows of one page are read and converted.
 * Read-only. The unpaged `list*` functions stay for agents and the terminal.
 */

/** The page sizes a person can choose; the first one is the default. */
export const PAGE_SIZES = [25, 50, 100, 200] as const;
export const PAGE_MAX = 200;

export interface PageRequest {
  /** Rows on the page, 1 to PAGE_MAX. Default: the first of PAGE_SIZES. */
  limit?: number;
  /** 1-based. A page past the end shows the last one. */
  page?: number;
}

export interface Paged<T, S extends string = string> {
  items: T[];
  /** Rows that match the filter. */
  total: number;
  /** Rows in the project before any filter. */
  all: number;
  /** Rows in the project by status, before any filter; empty for lists without a status. */
  counts: Partial<Record<S, number>>;
  /** The page shown, after limiting it to the existing ones. */
  page: number;
  pages: number;
  limit: number;
}

/** LIKE pattern for a literal piece of text: %, _ and the escape character match only themselves. */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Rows whose text contains the words, or the one a reference such as D-12 names. */
function matches(text: string | undefined, prefix: string, id: SQLiteColumn, columns: SQLiteColumn[]): SQL | undefined {
  const wanted = text?.trim();
  if (!wanted) return undefined;
  const pattern = likePattern(wanted);
  const parts = columns.map((c) => sql`${c} LIKE ${pattern} ESCAPE '\\'`);
  const ref = new RegExp(`^${prefix}-(\\d{1,15})$`, 'i').exec(wanted);
  if (ref) parts.push(sql`${id} = ${Number(ref[1])}`);
  return sql`(${sql.join(parts, sql` OR `)})`;
}

function window(total: number, req: PageRequest): { limit: number; page: number; pages: number; offset: number } {
  const limit = Math.min(Math.max(Math.trunc(req.limit ?? PAGE_SIZES[0]) || PAGE_SIZES[0], 1), PAGE_MAX);
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(Math.trunc(req.page ?? 1) || 1, 1), pages);
  return { limit, page, pages, offset: (page - 1) * limit };
}

type ListTable = typeof tables.decisions | typeof tables.rules | typeof tables.memoryEntries | typeof tables.questions | typeof tables.approvalRequests | typeof tables.handoffNotes | typeof tables.events;

function countRows(ctx: ProjectContext, table: ListTable, where: SQL | undefined): number {
  return ctx.db.select({ n: count() }).from(table).where(where).get()?.n ?? 0;
}

function countBy<S extends string>(ctx: ProjectContext, table: ListTable, column: SQLiteColumn): Partial<Record<S, number>> {
  const rows = ctx.db
    .select({ s: sql<S>`${column}`, n: count() })
    .from(table)
    .where(eq(table.projectId, ctx.projectId))
    .groupBy(column)
    .all();
  return Object.fromEntries(rows.map((r) => [r.s, r.n])) as Partial<Record<S, number>>;
}

const sum = (counts: Partial<Record<string, number>>): number => Object.values(counts).reduce<number>((a, b) => a + (b ?? 0), 0);

// -- knowledge ---------------------------------------------------------------

export interface DecisionFilter {
  text?: string;
  statuses?: readonly LifecycleStatus[];
  by?: string;
}

/** Decisions, newest first. */
export function pageDecisions(ctx: ProjectContext, filter: DecisionFilter = {}, req: PageRequest = {}): Paged<DecisionView, LifecycleStatus> {
  const t = tables.decisions;
  const where = and(
    eq(t.projectId, ctx.projectId),
    filter.statuses?.length ? inArray(t.lifecycleStatus, [...filter.statuses]) : undefined,
    filter.by ? eq(t.proposedBy, filter.by) : undefined,
    matches(filter.text, 'D', t.id, [t.title, t.decision, t.context, t.consequences]),
  );
  const counts = countBy<LifecycleStatus>(ctx, t, t.lifecycleStatus);
  const total = countRows(ctx, t, where);
  const w = window(total, req);
  const items = ctx.db.select().from(t).where(where).orderBy(desc(t.id)).limit(w.limit).offset(w.offset).all().map(decisionView);
  return { items, total, all: sum(counts), counts, page: w.page, pages: w.pages, limit: w.limit };
}

export interface RuleFilter {
  text?: string;
  statuses?: readonly LifecycleStatus[];
  severity?: RuleSeverity;
  by?: string;
}

/** Rules: mandatory ones first, then newest first. */
export function pageRules(ctx: ProjectContext, filter: RuleFilter = {}, req: PageRequest = {}): Paged<RuleView, LifecycleStatus> {
  const t = tables.rules;
  const where = and(
    eq(t.projectId, ctx.projectId),
    filter.statuses?.length ? inArray(t.lifecycleStatus, [...filter.statuses]) : undefined,
    filter.severity ? eq(t.severity, filter.severity) : undefined,
    filter.by ? eq(t.proposedBy, filter.by) : undefined,
    matches(filter.text, 'R', t.id, [t.text, t.scope]),
  );
  const counts = countBy<LifecycleStatus>(ctx, t, t.lifecycleStatus);
  const total = countRows(ctx, t, where);
  const w = window(total, req);
  const items = ctx.db
    .select()
    .from(t)
    .where(where)
    .orderBy(sql`CASE WHEN ${t.severity} = 'mandatory' THEN 0 ELSE 1 END`, desc(t.id))
    .limit(w.limit)
    .offset(w.offset)
    .all()
    .map(ruleView);
  return { items, total, all: sum(counts), counts, page: w.page, pages: w.pages, limit: w.limit };
}

export interface MemoryFilter {
  text?: string;
  statuses?: readonly LifecycleStatus[];
  kind?: MemoryKind;
  by?: string;
  /** Only entries whose key starts with this, or (`not`) only the others. */
  keyPrefix?: { is: string } | { not: string };
}

/** Memory entries: stale ones first, because they need a look, then newest first. */
export function pageMemory(ctx: ProjectContext, filter: MemoryFilter = {}, req: PageRequest = {}): Paged<MemoryView, LifecycleStatus> {
  const t = tables.memoryEntries;
  const prefix = filter.keyPrefix;
  const where = and(
    eq(t.projectId, ctx.projectId),
    filter.statuses?.length ? inArray(t.lifecycleStatus, [...filter.statuses]) : undefined,
    filter.kind ? eq(t.kind, filter.kind) : undefined,
    filter.by ? eq(t.provenance, filter.by) : undefined,
    prefix === undefined
      ? undefined
      : 'is' in prefix
        ? sql`substr(${t.factKey}, 1, ${prefix.is.length}) = ${prefix.is}`
        : sql`(${t.factKey} IS NULL OR substr(${t.factKey}, 1, ${prefix.not.length}) <> ${prefix.not})`,
    matches(filter.text, 'M', t.id, [t.summary, t.factKey, t.value]),
  );
  const counts = countBy<LifecycleStatus>(ctx, t, t.lifecycleStatus);
  const total = countRows(ctx, t, where);
  const w = window(total, req);
  const items = ctx.db
    .select()
    .from(t)
    .where(where)
    .orderBy(sql`CASE WHEN ${t.lifecycleStatus} = 'stale' THEN 0 ELSE 1 END`, desc(t.id))
    .limit(w.limit)
    .offset(w.offset)
    .all()
    .map((r) => memoryView(ctx.db, r));
  return { items, total, all: sum(counts), counts, page: w.page, pages: w.pages, limit: w.limit };
}

export interface QuestionFilter {
  text?: string;
  statuses?: readonly QuestionStatus[];
  blocking?: boolean;
  by?: string;
  /** Key of an imported phase, e.g. "F02". */
  phaseKey?: string;
}

/** Questions: the ones that block work first, then newest first. */
export function pageQuestions(ctx: ProjectContext, filter: QuestionFilter = {}, req: PageRequest = {}): Paged<QuestionView, QuestionStatus> {
  const t = tables.questions;
  const ii = tables.importItems;
  const where = and(
    eq(t.projectId, ctx.projectId),
    filter.statuses?.length ? inArray(t.status, [...filter.statuses]) : undefined,
    filter.blocking ? eq(t.blocking, true) : undefined,
    filter.by ? eq(t.createdBy, filter.by) : undefined,
    filter.phaseKey
      ? inArray(t.id, ctx.db.select({ id: ii.targetId }).from(ii).where(and(eq(ii.projectId, ctx.projectId), eq(ii.kind, 'question'), eq(ii.phaseKey, filter.phaseKey))))
      : undefined,
    matches(filter.text, 'Q', t.id, [t.text, t.answer]),
  );
  const counts = countBy<QuestionStatus>(ctx, t, t.status);
  const total = countRows(ctx, t, where);
  const w = window(total, req);
  const items = ctx.db
    .select()
    .from(t)
    .where(where)
    .orderBy(sql`CASE WHEN ${t.status} = 'open' AND ${t.blocking} THEN 0 ELSE 1 END`, desc(t.id))
    .limit(w.limit)
    .offset(w.offset)
    .all()
    .map(questionView);
  return { items, total, all: sum(counts), counts, page: w.page, pages: w.pages, limit: w.limit };
}

// -- approvals, notes, journal -------------------------------------------------

export interface ApprovalFilter {
  text?: string;
  statuses?: readonly ApprovalStatus[];
  target?: ApprovalTarget;
  by?: string;
}

/** Approval requests: waiting ones oldest first (`oldestFirst`), history newest first. */
export function pageApprovals(ctx: ProjectContext, filter: ApprovalFilter = {}, req: PageRequest & { oldestFirst?: boolean } = {}): Paged<ApprovalView, ApprovalStatus> {
  const t = tables.approvalRequests;
  const where = and(
    eq(t.projectId, ctx.projectId),
    filter.statuses?.length ? inArray(t.status, [...filter.statuses]) : undefined,
    filter.target ? eq(t.targetType, filter.target) : undefined,
    filter.by ? eq(t.requestedBy, filter.by) : undefined,
    matches(filter.text, 'A', t.id, [t.summary, t.resolutionReason]),
  );
  const counts = countBy<ApprovalStatus>(ctx, t, t.status);
  const total = countRows(ctx, t, where);
  const w = window(total, req);
  const items = ctx.db
    .select()
    .from(t)
    .where(where)
    .orderBy(req.oldestFirst ? asc(t.id) : desc(t.id))
    .limit(w.limit)
    .offset(w.offset)
    .all()
    .map(approvalView);
  return { items, total, all: sum(counts), counts, page: w.page, pages: w.pages, limit: w.limit };
}

export interface HandoffFilter {
  text?: string;
  by?: string;
  /** Notes about this task; null means notes about the whole project. */
  taskId?: number | null;
}

/** Handoff notes, newest first. */
export function pageHandoffs(ctx: ProjectContext, filter: HandoffFilter = {}, req: PageRequest = {}): Paged<HandoffView> {
  const t = tables.handoffNotes;
  const where = and(
    eq(t.projectId, ctx.projectId),
    filter.by ? eq(t.author, filter.by) : undefined,
    filter.taskId === undefined ? undefined : filter.taskId === null ? isNull(t.taskId) : eq(t.taskId, filter.taskId),
    matches(filter.text, 'H', t.id, [t.text]),
  );
  const all = countRows(ctx, t, eq(t.projectId, ctx.projectId));
  const total = countRows(ctx, t, where);
  const w = window(total, req);
  const items = ctx.db.select().from(t).where(where).orderBy(desc(t.id)).limit(w.limit).offset(w.offset).all().map(handoffView);
  return { items, total, all, counts: {}, page: w.page, pages: w.pages, limit: w.limit };
}

export interface EventFilter {
  /** Words in the event's data, its type or its actor. */
  text?: string;
  /** Event types, exact ("task.created") or a whole family ("task."). */
  types?: readonly string[];
  by?: string;
  /** ISO times: from (included) and to (excluded). */
  from?: string;
  to?: string;
}

/** Journal events, newest first. */
export function pageEvents(ctx: ProjectContext, filter: EventFilter = {}, req: PageRequest = {}): Paged<EventView> {
  const t = tables.events;
  const text = filter.text?.trim();
  const pattern = text ? likePattern(text) : null;
  const types = filter.types?.length
    ? sql`(${sql.join(filter.types.map((x) => (x.endsWith('.') ? sql`substr(${t.type}, 1, ${x.length}) = ${x}` : sql`${t.type} = ${x}`)), sql` OR `)})`
    : undefined;
  const where = and(
    eq(t.projectId, ctx.projectId),
    types,
    filter.by ? eq(t.actor, filter.by) : undefined,
    filter.from ? sql`${t.createdAt} >= ${filter.from}` : undefined,
    filter.to ? sql`${t.createdAt} < ${filter.to}` : undefined,
    pattern ? sql`(${t.payload} LIKE ${pattern} ESCAPE '\\' OR ${t.type} LIKE ${pattern} ESCAPE '\\' OR ${t.actor} LIKE ${pattern} ESCAPE '\\')` : undefined,
  );
  const all = countRows(ctx, t, eq(t.projectId, ctx.projectId));
  const filtered = Boolean(types || filter.by || filter.from || filter.to || pattern);
  const total = filtered ? countRows(ctx, t, where) : all;
  const w = window(total, req);
  const items = ctx.db.select().from(t).where(where).orderBy(desc(t.seq)).limit(w.limit).offset(w.offset).all().map(eventView);
  return { items, total, all, counts: {}, page: w.page, pages: w.pages, limit: w.limit };
}

// -- values for the filters ------------------------------------------------------

const AUTHOR_COLUMNS = {
  decisions: tables.decisions.proposedBy,
  rules: tables.rules.proposedBy,
  memory: tables.memoryEntries.provenance,
  questions: tables.questions.createdBy,
  approvals: tables.approvalRequests.requestedBy,
  notes: tables.handoffNotes.author,
  journal: tables.events.actor,
} as const;
const AUTHOR_TABLES = {
  decisions: tables.decisions,
  rules: tables.rules,
  memory: tables.memoryEntries,
  questions: tables.questions,
  approvals: tables.approvalRequests,
  notes: tables.handoffNotes,
  journal: tables.events,
} as const;
export type ListName = keyof typeof AUTHOR_COLUMNS;

/** Who wrote the records of a list, for its "by" filter. */
export function listAuthors(ctx: ProjectContext, list: ListName): string[] {
  const table: ListTable = AUTHOR_TABLES[list];
  const column = AUTHOR_COLUMNS[list];
  return ctx.db
    .selectDistinct({ by: sql<string>`${column}` })
    .from(table)
    .where(eq(table.projectId, ctx.projectId))
    .orderBy(column)
    .limit(100)
    .all()
    .map((r) => r.by);
}

export interface RecordOrigin {
  /** Key of the imported phase the record belongs to, and that phase's id when it still exists. */
  phase: string | null;
  phaseId: number | null;
  source: string | null;
}

/** Where these imported decisions or questions came from; records nobody imported are left out. */
export function originsOf(ctx: ProjectContext, kind: 'decision' | 'question', ids: readonly number[]): Map<number, RecordOrigin> {
  const out = new Map<number, RecordOrigin>();
  if (ids.length === 0) return out;
  const ii = tables.importItems;
  const ph = tables.phases;
  const rows = ctx.db
    .select({ id: ii.targetId, phase: ii.phaseKey, source: ii.sourcePath, phaseId: ph.id })
    .from(ii)
    .leftJoin(ph, and(eq(ph.projectId, ii.projectId), eq(ph.key, ii.phaseKey)))
    .where(and(eq(ii.projectId, ctx.projectId), eq(ii.kind, kind), inArray(ii.targetId, [...ids])))
    .all();
  for (const r of rows) out.set(r.id, { phase: r.phase, phaseId: r.phaseId, source: r.source });
  return out;
}

// -- one task's or phase's own rows -----------------------------------------------

/** Tasks of one phase, open ones first, at most `limit`, with the real count. */
export function phaseTasks(ctx: ProjectContext, phaseId: number, limit = PAGE_MAX): { tasks: TaskView[]; total: number } {
  const t = tables.tasks;
  const where = and(eq(t.projectId, ctx.projectId), eq(t.phaseId, phaseId));
  const total = ctx.db.select({ n: count() }).from(t).where(where).get()?.n ?? 0;
  const rows = ctx.db
    .select()
    .from(t)
    .where(where)
    .orderBy(sql`CASE WHEN ${t.status} = 'done' THEN 1 ELSE 0 END`, asc(t.id))
    .limit(limit)
    .all();
  const deps = dependencyMap(ctx.db, ctx.projectId);
  return { tasks: rows.map((r) => taskView(r, deps.get(r.id))), total };
}

export interface TaskStep {
  type: string;
  actor: string;
  at: string;
  /** For a status change: where it went. */
  to: string | null;
}

/** What happened to one task, oldest first, from the journal. */
export function taskSteps(ctx: ProjectContext, id: number, limit = 200): TaskStep[] {
  const ref = `T-${id}`;
  // The LIKE is a cheap first pass over the text; json_extract then decides.
  const rows = ctx.conn.sqlite
    .prepare(
      `SELECT type, actor, created_at AS at, json_extract(payload, '$.to') AS target
         FROM events
        WHERE project_id = ? AND payload LIKE ? AND (type LIKE 'task.%' OR type = 'handoff.noted')
          AND (json_extract(payload, '$.ref') = ? OR json_extract(payload, '$.task') = ?)
        ORDER BY seq DESC LIMIT ?`,
    )
    .all(ctx.projectId, `%"${ref}"%`, ref, ref, limit) as Array<{ type: string; actor: string; at: string; target: unknown }>;
  return rows.reverse().map((r) => ({ type: r.type, actor: r.actor, at: r.at, to: typeof r.target === 'string' && (TASK_STATUSES as readonly string[]).includes(r.target) ? r.target : null }));
}

// -- activity over time --------------------------------------------------------------

export interface DayCount {
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  events: number;
  /** Of those, the ones agents wrote. */
  agents: number;
}

/** Journal events per local day since `days` ago, only the days that have any, oldest first. */
export function activityByDay(ctx: ProjectContext, days: number, now = new Date()): DayCount[] {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Math.max(0, days - 1)).toISOString();
  return ctx.conn.sqlite
    .prepare(
      `SELECT date(created_at, 'localtime') AS day, count(*) AS events, sum(CASE WHEN actor LIKE 'agent:%' THEN 1 ELSE 0 END) AS agents
         FROM events WHERE project_id = ? AND created_at >= ? GROUP BY day ORDER BY day`,
    )
    .all(ctx.projectId, from) as DayCount[];
}

export interface Recap {
  events: number;
  /** Agents that did something, the busiest first. */
  agents: string[];
  finished: number;
  toReview: number;
  notes: number;
  decisions: number;
  questions: number;
}

/** What happened since a moment: counts from the journal, for "while you were away". */
export function recapSince(ctx: ProjectContext, since: string): Recap {
  const rows = ctx.conn.sqlite
    .prepare(
      `SELECT actor, type, CASE WHEN type = 'task.status_changed' THEN json_extract(payload, '$.to') END AS target, count(*) AS n
         FROM events WHERE project_id = ? AND created_at > ? AND actor LIKE 'agent:%' GROUP BY actor, type, target`,
    )
    .all(ctx.projectId, since) as Array<{ actor: string; type: string; target: string | null; n: number }>;
  const total = (keep: (r: (typeof rows)[number]) => boolean) => rows.filter(keep).reduce((a, r) => a + r.n, 0);
  const perAgent = new Map<string, number>();
  for (const r of rows) perAgent.set(r.actor, (perAgent.get(r.actor) ?? 0) + r.n);
  return {
    events: total(() => true),
    agents: [...perAgent].sort((a, b) => b[1] - a[1]).map(([actor]) => actor),
    finished: total((r) => r.type === 'task.status_changed' && r.target === 'done'),
    toReview: total((r) => r.type === 'task.status_changed' && r.target === 'in_review'),
    notes: total((r) => r.type === 'handoff.noted'),
    decisions: total((r) => r.type === 'decision.proposed' || r.type === 'rule.proposed'),
    questions: total((r) => r.type === 'question.opened'),
  };
}
