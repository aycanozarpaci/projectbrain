import { and, desc, eq, sql } from 'drizzle-orm';
import { tables, writeTransaction } from '@projectbrain/db';
import type { ContextResult } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { estimateTokens } from './context-engine.js';
import { nowIso } from './util.js';

/**
 * Version of the savings measurement written with each delivery. Method 1 (before 2026-12-19)
 * counted files an agent only got a title or a file name from; method 2 (before 2026-12-23)
 * counted a file again with every context of a session, and files whose facts were stale. Their
 * rows are kept but left out of the totals.
 */
export const SAVINGS_METHOD = 3;

/**
 * About what the definitions of the MCP tools add to a session when a client loads them all. It is
 * shown next to the totals, not added to them: some clients load only the tools they need.
 */
export const TOOL_DEFINITION_TOKENS = 3_100;

/** Actor recorded for the session-start hook's text; it is not an agent, so agent lists skip it. */
export const BRIEF_ACTOR = 'hook:session-start';

export type DeliveryKind = 'context' | 'brief';

/** Answers of all other tools: one row per agent and day, because only their sum matters. */
const ANSWERS = 'answers';

/** One context an agent received, with what reading the same information would have cost. */
export interface ContextDeliveryView {
  createdAt: string;
  actor: string;
  kind: DeliveryKind;
  task: string | null;
  deliveredTokens: number;
  equivalentTokens: number;
  savedTokens: number;
  sourceFiles: number;
}

export interface TokenSavings {
  /** Deliveries measured with the current method: contexts plus session-start texts. */
  deliveries: number;
  contexts: number;
  briefs: number;
  /** What ProjectBrain put into agent sessions: its cost. Contexts, session-start texts and answers. */
  deliveredTokens: number;
  contextTokens: number;
  /** Answers of all other tools, and the lines added to a context. They stand in for no file. */
  answerTokens: number;
  equivalentTokens: number;
  /** Estimated tokens of files the agents did not have to open, minus what stood in for them. */
  savedTokens: number;
  /** Share of the baseline that was not needed, 0-100, rounded down; null before the first delivery. */
  savedPercent: number | null;
  /** First and latest delivery measured with the current method. */
  since: string | null;
  lastAt: string | null;
  /** Deliveries recorded with an older method; kept, not counted. */
  olderExcluded: number;
  recent: ContextDeliveryView[];
}

function insertDelivery(ctx: ProjectContext, row: { actor: string; kind: DeliveryKind; taskRef: string | null; delivered: number; equivalent: number; sourceFiles: number }): void {
  writeTransaction(ctx.db, (tx) => {
    tx.insert(tables.contextDeliveries)
      .values({
        projectId: ctx.projectId,
        actor: row.actor,
        taskRef: row.taskRef,
        deliveredTokens: row.delivered,
        equivalentTokens: row.equivalent,
        sourceFiles: row.sourceFiles,
        kind: row.kind,
        method: SAVINGS_METHOD,
        createdAt: nowIso(),
      })
      .run();
  });
}

/**
 * Records a context that was delivered to an agent (pb_get_context). The numbers come from the
 * context engine's own measurement, so the totals describe real agent use, not a projection.
 */
export function recordContextDelivery(ctx: ProjectContext, actor: string, result: ContextResult): void {
  const s = result.savings;
  insertDelivery(ctx, { actor, kind: 'context', taskRef: result.task?.ref ?? null, delivered: s.deliveredTokens, equivalent: s.equivalentTokens, sourceFiles: s.sourceFiles });
}

/**
 * Records the session-start hook's text as a cost. It stands in for no file, so it saves nothing;
 * counting it keeps the totals honest about what ProjectBrain adds to every session.
 */
export function recordBriefDelivery(ctx: ProjectContext, text: string): void {
  const tokens = estimateTokens(text);
  insertDelivery(ctx, { actor: BRIEF_ACTOR, kind: 'brief', taskRef: null, delivered: tokens, equivalent: tokens, sourceFiles: 0 });
}

/** Adds what other tool answers cost an agent to its row of the day. */
export function recordAnswerTokens(ctx: ProjectContext, actor: string, tokens: number): void {
  const now = nowIso();
  writeTransaction(ctx.db, (tx) => {
    const d = tables.contextDeliveries;
    const added = tx
      .update(d)
      .set({ deliveredTokens: sql`${d.deliveredTokens} + ${tokens}`, equivalentTokens: sql`${d.equivalentTokens} + ${tokens}` })
      .where(and(eq(d.projectId, ctx.projectId), eq(d.actor, actor), eq(d.kind, ANSWERS), eq(d.method, SAVINGS_METHOD), sql`date(${d.createdAt}, 'localtime') = date(${now}, 'localtime')`))
      .run();
    if (added.changes > 0) return;
    tx.insert(d)
      .values({ projectId: ctx.projectId, actor, taskRef: null, deliveredTokens: tokens, equivalentTokens: tokens, sourceFiles: 0, kind: ANSWERS, method: SAVINGS_METHOD, createdAt: now })
      .run();
  });
}

export function percentSaved(delivered: number, equivalent: number): number | null {
  if (equivalent <= 0) return null;
  return Math.max(0, Math.floor(((equivalent - delivered) / equivalent) * 100));
}

export interface SavingsDay {
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  contextTokens: number;
  briefTokens: number;
  answerTokens: number;
  savedTokens: number;
}

export interface SavingsAgent {
  actor: string;
  deliveries: number;
  deliveredTokens: number;
  savedTokens: number;
}

/** What was given per local day (only days that have any) and per agent, over the last `days`; `deliveries` counts contexts and session starts. */
export function savingsBreakdown(ctx: ProjectContext, days: number, now = new Date()): { days: SavingsDay[]; agents: SavingsAgent[] } {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Math.max(0, days - 1)).toISOString();
  const db = ctx.conn.sqlite;
  const where = 'WHERE project_id = ? AND method = ? AND created_at >= ?';
  return {
    days: db
      .prepare(
        `SELECT date(created_at, 'localtime') AS day,
                sum(CASE WHEN kind = 'context' THEN delivered_tokens ELSE 0 END) AS contextTokens,
                sum(CASE WHEN kind = 'brief' THEN delivered_tokens ELSE 0 END) AS briefTokens,
                sum(CASE WHEN kind = 'answers' THEN delivered_tokens ELSE 0 END) AS answerTokens,
                sum(equivalent_tokens - delivered_tokens) AS savedTokens
           FROM context_deliveries ${where} GROUP BY day ORDER BY day`,
      )
      .all(ctx.projectId, SAVINGS_METHOD, from) as SavingsDay[],
    agents: db
      .prepare(
        `SELECT actor, sum(kind <> 'answers') AS deliveries, sum(delivered_tokens) AS deliveredTokens, sum(equivalent_tokens - delivered_tokens) AS savedTokens
           FROM context_deliveries ${where} GROUP BY actor ORDER BY deliveredTokens DESC LIMIT 8`,
      )
      .all(ctx.projectId, SAVINGS_METHOD, from) as SavingsAgent[],
  };
}

/** Totals and the latest deliveries measured with the current method; read-only. */
export function tokenSavings(ctx: ProjectContext, opts: { recent?: number } = {}): TokenSavings {
  const d = tables.contextDeliveries;
  const current = and(eq(d.projectId, ctx.projectId), eq(d.method, SAVINGS_METHOD));
  const totals = ctx.db
    .select({
      n: sql<number>`coalesce(sum(CASE WHEN ${d.kind} <> ${ANSWERS} THEN 1 ELSE 0 END), 0)`,
      contexts: sql<number>`coalesce(sum(CASE WHEN ${d.kind} = 'context' THEN 1 ELSE 0 END), 0)`,
      contextTokens: sql<number>`coalesce(sum(CASE WHEN ${d.kind} = 'context' THEN ${d.deliveredTokens} ELSE 0 END), 0)`,
      answerTokens: sql<number>`coalesce(sum(CASE WHEN ${d.kind} = ${ANSWERS} THEN ${d.deliveredTokens} ELSE 0 END), 0)`,
      delivered: sql<number>`coalesce(sum(${d.deliveredTokens}), 0)`,
      equivalent: sql<number>`coalesce(sum(${d.equivalentTokens}), 0)`,
      since: sql<string | null>`min(${d.createdAt})`,
      last: sql<string | null>`max(${d.createdAt})`,
    })
    .from(d)
    .where(current)
    .get() ?? { n: 0, contexts: 0, contextTokens: 0, answerTokens: 0, delivered: 0, equivalent: 0, since: null, last: null };
  const older = ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(d)
    .where(and(eq(d.projectId, ctx.projectId), sql`${d.method} <> ${SAVINGS_METHOD}`))
    .get() ?? { n: 0 };
  const recent = ctx.db
    .select()
    .from(d)
    .where(and(current, sql`${d.kind} <> ${ANSWERS}`))
    .orderBy(desc(d.id))
    .limit(Math.min(Math.max(opts.recent ?? 10, 0), 100))
    .all()
    .map((r) => ({
      createdAt: r.createdAt,
      actor: r.actor,
      kind: (r.kind === 'brief' ? 'brief' : 'context') as DeliveryKind,
      task: r.taskRef,
      deliveredTokens: r.deliveredTokens,
      equivalentTokens: r.equivalentTokens,
      savedTokens: r.equivalentTokens - r.deliveredTokens,
      sourceFiles: r.sourceFiles,
    }));
  const n = Number(totals.n);
  const contexts = Number(totals.contexts);
  const delivered = Number(totals.delivered);
  const equivalent = Number(totals.equivalent);
  return {
    deliveries: n,
    contexts,
    briefs: n - contexts,
    deliveredTokens: delivered,
    contextTokens: Number(totals.contextTokens),
    answerTokens: Number(totals.answerTokens),
    equivalentTokens: equivalent,
    savedTokens: equivalent - delivered,
    savedPercent: n === 0 ? null : percentSaved(delivered, equivalent),
    since: totals.since ?? null,
    lastAt: totals.last ?? null,
    olderExcluded: Number(older.n),
    recent,
  };
}
