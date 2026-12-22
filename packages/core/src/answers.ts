import { and, desc, eq, gt, like, or } from 'drizzle-orm';
import { appendEvents, tables, writeTransaction } from '@projectbrain/db';
import { ActorSchema, formatRef, parseInput, type QuestionView } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { nowIso } from './util.js';
import { questionView } from './views.js';

/**
 * The way back: a person answers a question in the dashboard or a terminal, and each agent of the
 * project gets that answer once, with its next ProjectBrain call. The journal records the reading,
 * so the person sees that the answer arrived.
 */

/** Answers older than this are not handed over any more; what still matters is a decision by then. */
export const ANSWER_DAYS = 14;
/** Most answers handed over with one call. */
export const ANSWERS_AT_ONCE = 5;
const READ = 'question.answer_read';

/** Questions a person answered lately, the newest answer first. Answers from agents and from imported plans are left out. */
export function recentAnswers(ctx: ProjectContext, now = Date.now()): QuestionView[] {
  const q = tables.questions;
  const since = new Date(now - ANSWER_DAYS * 86_400_000).toISOString();
  return ctx.db
    .select()
    .from(q)
    .where(and(eq(q.projectId, ctx.projectId), eq(q.status, 'answered'), gt(q.updatedAt, since), or(like(q.answeredBy, 'ui:%'), like(q.answeredBy, 'cli:%'))))
    .orderBy(desc(q.updatedAt), desc(q.id))
    .all()
    .map(questionView);
}

interface Reading {
  actor: string;
  ref: string;
  at: string;
}

const readings = (ctx: ProjectContext, since: string): Reading[] =>
  ctx.conn.sqlite
    .prepare(`SELECT actor, json_extract(payload, '$.ref') AS ref, created_at AS at FROM events WHERE project_id = ? AND type = ? AND created_at >= ? ORDER BY seq`)
    .all(ctx.projectId, READ, since) as Reading[];

/**
 * The answers this agent has not seen, and marks them as read by it. An answer that was changed
 * after the agent read it counts as new. Costs one query while there is nothing to hand over.
 */
export function takeAnswers(ctx: ProjectContext, actorInput: string): QuestionView[] {
  const recent = recentAnswers(ctx);
  if (recent.length === 0) return [];
  const actor = parseInput(ActorSchema, actorInput);
  const oldest = recent.at(-1)!.updatedAt;
  const mine = readings(ctx, oldest).filter((r) => r.actor === actor);
  const unread = recent.filter((q) => !mine.some((r) => r.ref === q.ref && r.at >= q.updatedAt)).slice(0, ANSWERS_AT_ONCE);
  markAnswersRead(ctx, unread, actor);
  return unread;
}

export function markAnswersRead(ctx: ProjectContext, answers: ReadonlyArray<Pick<QuestionView, 'ref'>>, actor: string): void {
  if (answers.length === 0) return;
  const now = nowIso();
  writeTransaction(ctx.db, (tx) => {
    appendEvents(tx, ctx.projectId, answers.map((q) => ({ type: READ, actor, payload: { ref: q.ref } })), now);
  });
}

/** Which agents got the current answer of a question, the first one first. */
export function answerReaders(ctx: ProjectContext, id: number): Array<{ actor: string; at: string }> {
  const q = ctx.db.select().from(tables.questions).where(and(eq(tables.questions.projectId, ctx.projectId), eq(tables.questions.id, id))).get();
  if (q === undefined || q.status !== 'answered') return [];
  const seen = new Map<string, string>();
  for (const r of readings(ctx, q.updatedAt)) if (r.ref === formatRef('question', id) && !seen.has(r.actor)) seen.set(r.actor, r.at);
  return [...seen].map(([actor, at]) => ({ actor, at }));
}
