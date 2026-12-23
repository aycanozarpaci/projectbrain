/**
 * Human-only actions: approving, rejecting and archiving.
 *
 * This module is the trust boundary of the approval policy. Only the CLI imports it, and only
 * after a person confirmed the action on an interactive terminal. The MCP server must never
 * import it (enforced by a boundary test). See PROJECT_SPEC "Threat model" for what this does
 * and does not guarantee.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction, type Executor } from '@projectbrain/db';
import {
  ActorSchema,
  formatRef,
  parseInput,
  PbError,
  RejectInput,
  type ApprovalView,
  type ImportView,
  type Ref, msg } from '@projectbrain/shared';
import type { ProjectContext } from '../context.js';
import { getLifecycleRow, transitionEntity, type LifecycleEntity, type MemoryRow } from '../memory-store.js';
import { approvalDigest, getApproval } from '../queries.js';
import { nowIso } from '../util.js';
import { updateVersioned } from '../versioning.js';
import { approvalView, replacementOf, type ApprovalRow } from '../views.js';
import { assertConfirmation, type ConfirmationChannel, type HumanConfirmation } from './confirmation.js';

/** Approve and reject may also be confirmed in a dashboard session opened from a terminal. */
const APPROVAL_CHANNELS: readonly ConfirmationChannel[] = ['cli-tty', 'ui-session'];
import { evaluateGate, getTaskRow } from '../tasks.js';
import { applyImport, rejectImport } from './imports.js';

export { createConfirmationCode, type ConfirmationChannel, type HumanConfirmation } from './confirmation.js';
export { startOver, trustProject } from './projects.js';
export { addPhase, editPhase, removePhase, waiveTaskReview } from './phases.js';

function getPendingApproval(tx: Executor, projectId: number, id: number): ApprovalRow {
  const row = tx.select().from(tables.approvalRequests).where(eq(tables.approvalRequests.id, id)).get();
  if (row === undefined || row.projectId !== projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('approval', id) }));
  if (row.status !== 'pending') {
    throw new PbError('INVALID_STATE', msg('{ref} was already {status}; a new proposal is needed', { ref: formatRef('approval', id), status: row.status }), {
      status: row.status,
    });
  }
  return row;
}

function resolveRequest(
  tx: Executor,
  row: ApprovalRow,
  status: 'approved' | 'rejected',
  actor: string,
  reason: string | null,
  now: string,
  channel: ConfirmationChannel,
): ApprovalRow {
  updateVersioned(tx, tables.approvalRequests, 'approval', row.id, row.version, {
    status,
    resolvedBy: actor,
    resolutionReason: reason,
    confirmationChannel: channel,
    resolvedAt: now,
  });
  appendEvent(
    tx,
    row.projectId,
    {
      type: `approval.${status}`,
      actor,
      payload: { ref: formatRef('approval', row.id), target: formatRef(row.targetType, row.targetId), channel, reason },
    },
    now,
  );
  return tx.select().from(tables.approvalRequests).where(eq(tables.approvalRequests.id, row.id)).get()!;
}

/** A person accepts a task in review: it becomes done if the completion gate still holds. */
function approveTaskReview(tx: Executor, projectId: number, request: ApprovalRow, actor: string, now: string): void {
  const task = getTaskRow(tx, projectId, request.targetId);
  const ref = formatRef('task', task.id);
  if (task.status !== 'in_review') throw new PbError('INVALID_STATE', msg('{ref} is {status}, not in_review', { ref, status: task.status }));
  const gate = evaluateGate(tx, projectId, task);
  if (!gate.passed) {
    throw new PbError('GATE_FAILED', msg('{ref} cannot be done: {unmet}', { ref, unmet: gate.unmet.join('; ') }), { ref, to: 'done', unmet: gate.unmet });
  }
  updateVersioned(tx, tables.tasks, 'task', task.id, task.version, { status: 'done', updatedAt: now });
  appendEvent(
    tx,
    projectId,
    { type: 'task.status_changed', actor, payload: { ref, from: 'in_review', to: 'done', review: formatRef('approval', request.id) } },
    now,
  );
}

/** A person sends a task back: in_progress, a new evidence round, and the reason as a handoff note. */
function returnTaskFromReview(tx: Executor, projectId: number, request: ApprovalRow, reason: string, actor: string, now: string): void {
  const task = getTaskRow(tx, projectId, request.targetId);
  const ref = formatRef('task', task.id);
  if (task.status !== 'in_review') throw new PbError('INVALID_STATE', msg('{ref} is {status}, not in_review', { ref, status: task.status }));
  updateVersioned(tx, tables.tasks, 'task', task.id, task.version, { status: 'in_progress', evidenceRound: task.evidenceRound + 1, updatedAt: now });
  appendEvent(
    tx,
    projectId,
    { type: 'task.status_changed', actor, payload: { ref, from: 'in_review', to: 'in_progress', review: formatRef('approval', request.id), reason } },
    now,
  );
  const note = tx
    .insert(tables.handoffNotes)
    .values({ projectId, taskId: task.id, text: `Review ${formatRef('approval', request.id)} returned ${ref}: ${reason}`, author: actor, createdAt: now })
    .returning()
    .get();
  appendEvent(tx, projectId, { type: 'handoff.noted', actor, payload: { ref: formatRef('handoff', note.id), task: ref } }, now);
}

/** For a memory entry proposed with the key of a stale one: that entry makes room, and the key is returned. */
function takeKey(tx: Executor, target: MemoryRow, actor: string, now: string): string | null {
  const replacement = replacementOf(target);
  if (replacement === null) return null;
  const me = tables.memoryEntries;
  const holder = tx
    .select()
    .from(me)
    .where(and(eq(me.projectId, target.projectId), eq(me.factKey, replacement.key), inArray(me.lifecycleStatus, ['proposed', 'active', 'stale'])))
    .get();
  if (holder === undefined) return replacement.key;
  if (formatRef('memory', holder.id) !== replacement.replaces) {
    throw new PbError('INVALID_STATE', msg('key "{key}" is already used by {ref}', { key: replacement.key, ref: formatRef('memory', holder.id) }));
  }
  transitionEntity(tx, 'memory', holder, 'superseded', {
    actor,
    now,
    event: 'memory.superseded',
    payload: { by: formatRef('memory', target.id) },
    extra: { supersededById: target.id },
  });
  return replacement.key;
}

/**
 * Activates the proposal behind a pending approval request, or completes a task in review.
 * `shown` is the `approvalDigest` of what the person saw. It is compared in the same transaction
 * that writes, so an approval never covers anything that changed after it was shown.
 */
export function approve(ctx: ProjectContext, approvalId: number, confirmation: HumanConfirmation, shown: string): ApprovalView {
  const actor = assertConfirmation(confirmation, APPROVAL_CHANNELS);
  const channel = confirmation.channel;
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const request = getPendingApproval(tx, ctx.projectId, approvalId);
    const detail = getApproval(ctx, approvalId);
    if (approvalDigest(detail) !== shown) {
      const ref = formatRef('approval', approvalId);
      throw new PbError('APPROVAL_STALE', msg('{ref} changed since it was shown; read it again and decide on what it says now', { ref }), { ref });
    }
    if (request.targetType === 'task') {
      approveTaskReview(tx, ctx.projectId, request, actor, now);
      return approvalView(resolveRequest(tx, request, 'approved', actor, null, now, channel));
    }
    if (request.targetType === 'import') {
      applyImport(tx, ctx.projectId, request, detail.target as ImportView, actor, now);
      return approvalView(resolveRequest(tx, request, 'approved', actor, null, now, channel));
    }
    const entity: LifecycleEntity = request.targetType;
    const target = getLifecycleRow(tx, entity, ctx.projectId, request.targetId);
    if (target.lifecycleStatus !== 'proposed') {
      throw new PbError('INVALID_STATE', msg('{ref} is {status}, not proposed', { ref: formatRef(entity, target.id), status: target.lifecycleStatus }));
    }

    if (entity === 'decision' && request.action === 'supersede') {
      const decision = getLifecycleRow(tx, 'decision', ctx.projectId, target.id);
      const oldId = decision.supersedesId;
      if (oldId === null) throw new PbError('INVALID_STATE', msg('{ref} does not name a decision to supersede', { ref: formatRef('decision', target.id) }));
      const old = getLifecycleRow(tx, 'decision', ctx.projectId, oldId);
      transitionEntity(tx, 'decision', old, 'superseded', {
        actor,
        now,
        event: 'decision.superseded',
        payload: { by: formatRef('decision', target.id) },
        extra: { supersededById: target.id },
      });
    }

    const key = entity === 'memory' ? takeKey(tx, getLifecycleRow(tx, 'memory', ctx.projectId, target.id), actor, now) : null;

    transitionEntity(tx, entity, target, 'active', {
      actor,
      now,
      event: `${entity}.approved`,
      verification: 'user_approved',
      ...(key === null ? {} : { extra: { factKey: key } }),
      payload: { approval: formatRef('approval', request.id) },
    });
    return approvalView(resolveRequest(tx, request, 'approved', actor, null, now, channel));
  });
}

/** Rejects a pending proposal. Rejection is final for that proposal. */
export function reject(ctx: ProjectContext, approvalId: number, reasonInput: string, confirmation: HumanConfirmation): ApprovalView {
  const actor = assertConfirmation(confirmation, APPROVAL_CHANNELS);
  const channel = confirmation.channel;
  const { reason } = parseInput(RejectInput, { reason: reasonInput });
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const request = getPendingApproval(tx, ctx.projectId, approvalId);
    if (request.targetType === 'task') {
      returnTaskFromReview(tx, ctx.projectId, request, reason, actor, now);
      return approvalView(resolveRequest(tx, request, 'rejected', actor, reason, now, channel));
    }
    if (request.targetType === 'import') {
      rejectImport(tx, ctx.projectId, request, reason, actor, now);
      return approvalView(resolveRequest(tx, request, 'rejected', actor, reason, now, channel));
    }
    const entity: LifecycleEntity = request.targetType;
    const target = getLifecycleRow(tx, entity, ctx.projectId, request.targetId);
    transitionEntity(tx, entity, target, 'rejected', {
      actor,
      now,
      event: `${entity}.rejected`,
      payload: { approval: formatRef('approval', request.id), reason },
    });
    return approvalView(resolveRequest(tx, request, 'rejected', actor, reason, now, channel));
  });
}

/** Archives an active or stale memory entry, decision or rule (for example a rule that no longer applies). */
export function archive(ctx: ProjectContext, ref: Ref, reasonInput: string, confirmation: HumanConfirmation): { ref: string; status: 'archived' } {
  const actor = assertConfirmation(confirmation);
  const { reason } = parseInput(RejectInput, { reason: reasonInput });
  if (ref.entity !== 'memory' && ref.entity !== 'decision' && ref.entity !== 'rule') {
    throw new PbError('VALIDATION', msg('only memory entries, decisions and rules can be archived, not a {entity}', { entity: ref.entity }));
  }
  const entity: LifecycleEntity = ref.entity;
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const row = getLifecycleRow(tx, entity, ctx.projectId, ref.id);
    transitionEntity(tx, entity, row, 'archived', { actor, now, event: `${entity}.archived`, payload: { reason, channel: 'cli-tty' } });
    return { ref: formatRef(entity, ref.id), status: 'archived' as const };
  });
}
