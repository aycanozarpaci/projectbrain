import { and, desc, eq, isNull } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction } from '@projectbrain/db';
import { ActorSchema, AddHandoffInput, formatRef, parseInput, PbError, type HandoffView, msg } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { nowIso } from './util.js';

type HandoffRow = typeof tables.handoffNotes.$inferSelect;

export function handoffView(r: HandoffRow): HandoffView {
  return {
    ref: formatRef('handoff', r.id),
    task: r.taskId === null ? null : formatRef('task', r.taskId),
    text: r.text,
    author: r.author,
    createdAt: r.createdAt,
  };
}

/**
 * Handoff notes are routine progress ("what I did, what is next") that one agent session
 * leaves for the next. They are auto-captured: no approval, and never treated as rules.
 */
export function addHandoff(ctx: ProjectContext, input: unknown, actorInput: string): HandoffView {
  const data = parseInput(AddHandoffInput, input);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    if (data.taskId !== undefined) {
      const task = tx.select({ projectId: tables.tasks.projectId }).from(tables.tasks).where(eq(tables.tasks.id, data.taskId)).get();
      if (task === undefined || task.projectId !== ctx.projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('task', data.taskId) }));
    }
    const row = tx
      .insert(tables.handoffNotes)
      .values({ projectId: ctx.projectId, taskId: data.taskId ?? null, text: data.text, author: actor, createdAt: now })
      .returning()
      .get();
    appendEvent(
      tx,
      ctx.projectId,
      { type: 'handoff.noted', actor, payload: { ref: formatRef('handoff', row.id), task: row.taskId === null ? null : formatRef('task', row.taskId) } },
      now,
    );
    return handoffView(row);
  });
}

export function getHandoff(ctx: ProjectContext, id: number): HandoffView {
  const row = ctx.db.select().from(tables.handoffNotes).where(eq(tables.handoffNotes.id, id)).get();
  if (row === undefined || row.projectId !== ctx.projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('handoff', id) }));
  return handoffView(row);
}

/** Newest first. `taskId: null` means project-level notes only; undefined means all notes. */
export function listHandoffs(ctx: ProjectContext, opts: { taskId?: number | null; limit?: number } = {}): HandoffView[] {
  const h = tables.handoffNotes;
  const where =
    opts.taskId === undefined
      ? eq(h.projectId, ctx.projectId)
      : opts.taskId === null
        ? and(eq(h.projectId, ctx.projectId), isNull(h.taskId))
        : and(eq(h.projectId, ctx.projectId), eq(h.taskId, opts.taskId));
  return ctx.db
    .select()
    .from(h)
    .where(where)
    .orderBy(desc(h.id))
    .limit(opts.limit ?? 20)
    .all()
    .map(handoffView);
}
