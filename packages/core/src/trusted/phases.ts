/**
 * Human-only changes to the plan: phases (the approval policy lists "phase restructuring" as
 * needing approval) and waiving a task's review requirement. Each needs a HumanConfirmation.
 */
import { and, asc, eq, gte, gt, lte, ne, sql } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction, type Executor } from '@projectbrain/db';
import { AddPhaseInput, EditPhaseInput, ExpectedVersion, formatRef, parseInput, PbError, RejectInput, type PhaseView, type TaskView, msg } from '@projectbrain/shared';
import type { ProjectContext } from '../context.js';
import { getPhaseRow, phaseViews } from '../phases.js';
import { getTask, getTaskRow } from '../tasks.js';
import { nowIso } from '../util.js';
import { updateVersioned } from '../versioning.js';
import { assertConfirmation, type HumanConfirmation } from './confirmation.js';

const p = tables.phases;

function phaseCount(tx: Executor, projectId: number): number {
  return tx.select({ n: sql<number>`count(*)` }).from(p).where(eq(p.projectId, projectId)).get()!.n;
}

/** Shifts positions in [from, to] by `delta`, keeping positions contiguous. */
function shift(tx: Executor, projectId: number, from: number, to: number, delta: 1 | -1, except?: number): void {
  tx.update(p)
    .set({ position: sql`${p.position} + ${delta}`, version: sql`${p.version} + 1` })
    .where(and(eq(p.projectId, projectId), gte(p.position, from), lte(p.position, to), ...(except === undefined ? [] : [ne(p.id, except)])))
    .run();
}

/** Marks every unfinished task of the phase as requiring review. Returns how many changed. */
function requireReviewForTasks(tx: Executor, projectId: number, phaseId: number, now: string): number {
  const t = tables.tasks;
  return tx
    .update(t)
    .set({ requiresReview: true, updatedAt: now, version: sql`${t.version} + 1` })
    .where(and(eq(t.projectId, projectId), eq(t.phaseId, phaseId), ne(t.status, 'done'), eq(t.requiresReview, false)))
    .run().changes;
}

export function addPhase(ctx: ProjectContext, input: unknown, confirmation: HumanConfirmation): PhaseView {
  const actor = assertConfirmation(confirmation);
  const data = parseInput(AddPhaseInput, input);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const count = phaseCount(tx, ctx.projectId);
    const position = Math.min(data.position ?? count + 1, count + 1);
    shift(tx, ctx.projectId, position, count, 1);
    const row = tx
      .insert(p)
      .values({
        projectId: ctx.projectId,
        name: data.name,
        description: data.description ?? null,
        position,
        requiresReview: data.requiresReview,
        createdBy: actor,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    appendEvent(
      tx,
      ctx.projectId,
      { type: 'phase.created', actor, payload: { ref: formatRef('phase', row.id), name: row.name, position, requiresReview: row.requiresReview, channel: 'cli-tty' } },
      now,
    );
    return phaseViews(tx, ctx.projectId, [row])[0]!;
  });
}

export function editPhase(ctx: ProjectContext, id: number, input: unknown, expectedVersionInput: number, confirmation: HumanConfirmation): PhaseView {
  const actor = assertConfirmation(confirmation);
  const data = parseInput(EditPhaseInput, input);
  const expectedVersion = parseInput(ExpectedVersion, expectedVersionInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const row = getPhaseRow(tx, ctx.projectId, id);
    updateVersioned(tx, p, 'phase', id, expectedVersion, {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(data.requiresReview !== undefined ? { requiresReview: data.requiresReview } : {}),
      ...(data.state !== undefined ? { state: data.state } : {}),
      ...(data.stateNote !== undefined ? { stateNote: data.stateNote } : {}),
      updatedAt: now,
    });
    if (data.position !== undefined) {
      const to = Math.min(data.position, phaseCount(tx, ctx.projectId));
      if (to < row.position) shift(tx, ctx.projectId, to, row.position - 1, 1, id);
      if (to > row.position) shift(tx, ctx.projectId, row.position + 1, to, -1, id);
      tx.update(p).set({ position: to }).where(eq(p.id, id)).run();
    }
    // Turning review on reaches the phase's unfinished tasks; turning it off does not clear theirs
    // (use waiveTaskReview per task).
    const tasksMarked = data.requiresReview === true && !row.requiresReview ? requireReviewForTasks(tx, ctx.projectId, id, now) : 0;
    appendEvent(
      tx,
      ctx.projectId,
      {
        type: 'phase.updated',
        actor,
        payload: { ref: formatRef('phase', id), fields: Object.keys(data).filter((k) => (data as Record<string, unknown>)[k] !== undefined), tasksMarked, channel: 'cli-tty' },
      },
      now,
    );
    return phaseViews(tx, ctx.projectId, [getPhaseRow(tx, ctx.projectId, id)])[0]!;
  });
}

/** Removes an empty phase. A phase with tasks must be emptied first, so no task loses its plan silently. */
export function removePhase(ctx: ProjectContext, id: number, confirmation: HumanConfirmation): { ref: string; removed: true } {
  const actor = assertConfirmation(confirmation);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const row = getPhaseRow(tx, ctx.projectId, id);
    const ref = formatRef('phase', id);
    const tasks = tx
      .select({ id: tables.tasks.id })
      .from(tables.tasks)
      .where(eq(tables.tasks.phaseId, id))
      .orderBy(asc(tables.tasks.id))
      .all();
    if (tasks.length > 0) {
      throw new PbError('INVALID_STATE', msg('{ref} still has tasks ({tasks}); move them to another phase first', { ref, tasks: tasks.map((t) => formatRef('task', t.id)).join(', ') }));
    }
    tx.delete(p).where(eq(p.id, id)).run();
    tx.update(p)
      .set({ position: sql`${p.position} - 1`, version: sql`${p.version} + 1` })
      .where(and(eq(p.projectId, ctx.projectId), gt(p.position, row.position)))
      .run();
    appendEvent(tx, ctx.projectId, { type: 'phase.removed', actor, payload: { ref, name: row.name, channel: 'cli-tty' } }, now);
    return { ref, removed: true as const };
  });
}

/** Clears a task's review requirement. Only a person can do this; anyone can set it. */
export function waiveTaskReview(ctx: ProjectContext, taskId: number, reasonInput: string, confirmation: HumanConfirmation): TaskView {
  const actor = assertConfirmation(confirmation);
  const { reason } = parseInput(RejectInput, { reason: reasonInput });
  const now = nowIso();
  writeTransaction(ctx.db, (tx) => {
    const row = getTaskRow(tx, ctx.projectId, taskId);
    const ref = formatRef('task', taskId);
    if (!row.requiresReview) throw new PbError('INVALID_STATE', msg('{ref} does not require review', { ref }));
    if (row.status === 'in_review') throw new PbError('INVALID_STATE', msg('{ref} is in review; approve or reject the review instead', { ref }));
    updateVersioned(tx, tables.tasks, 'task', taskId, row.version, { requiresReview: false, updatedAt: now });
    appendEvent(tx, ctx.projectId, { type: 'task.review_waived', actor, payload: { ref, reason, channel: 'cli-tty' } }, now);
  });
  return getTask(ctx, taskId);
}
