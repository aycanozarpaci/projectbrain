import { eq } from 'drizzle-orm';
import { appendEvent, tables, type Executor } from '@projectbrain/db';
import { formatRef, PbError, type LifecycleStatus, type VerificationStatus, msg } from '@projectbrain/shared';
import { assertLifecycleTransition } from './lifecycle.js';
import { updateVersioned } from './versioning.js';

export type MemoryRow = typeof tables.memoryEntries.$inferSelect;
export type DecisionRow = typeof tables.decisions.$inferSelect;
export type RuleRow = typeof tables.rules.$inferSelect;

/** Entities that share the memory lifecycle and need approval to become active. */
export const LIFECYCLE_TABLES = {
  memory: tables.memoryEntries,
  decision: tables.decisions,
  rule: tables.rules,
} as const;
export type LifecycleEntity = keyof typeof LIFECYCLE_TABLES;

interface LifecycleRow {
  id: number;
  projectId: number;
  lifecycleStatus: LifecycleStatus;
  version: number;
}

export function getLifecycleRow(tx: Executor, entity: 'memory', projectId: number, id: number): MemoryRow;
export function getLifecycleRow(tx: Executor, entity: 'decision', projectId: number, id: number): DecisionRow;
export function getLifecycleRow(tx: Executor, entity: 'rule', projectId: number, id: number): RuleRow;
export function getLifecycleRow(tx: Executor, entity: LifecycleEntity, projectId: number, id: number): LifecycleRow;
export function getLifecycleRow(tx: Executor, entity: LifecycleEntity, projectId: number, id: number): LifecycleRow {
  const table = LIFECYCLE_TABLES[entity];
  const row = (tx as Executor).select().from(table).where(eq(table.id, id)).get() as LifecycleRow | undefined;
  if (row === undefined || row.projectId !== projectId) {
    throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef(entity, id) }));
  }
  return row;
}

export function getMemory(tx: Executor, projectId: number, id: number): MemoryRow {
  return getLifecycleRow(tx, 'memory', projectId, id);
}

export interface TransitionOptions {
  actor: string;
  now: string;
  event: string;
  payload?: Record<string, unknown>;
  verification?: VerificationStatus;
  extra?: Record<string, unknown>;
}

/**
 * Moves a memory entry, decision or rule to a new lifecycle status: validates the move,
 * checks the version, and appends a journal event. Returns the new version.
 */
export function transitionEntity(
  tx: Executor,
  entity: LifecycleEntity,
  row: LifecycleRow & { factKey?: string | null },
  to: LifecycleStatus,
  opts: TransitionOptions,
): number {
  const ref = formatRef(entity, row.id);
  assertLifecycleTransition(ref, row.lifecycleStatus, to);
  updateVersioned(tx, LIFECYCLE_TABLES[entity], entity, row.id, row.version, {
    lifecycleStatus: to,
    updatedAt: opts.now,
    ...(opts.verification !== undefined ? { verificationStatus: opts.verification } : {}),
    ...opts.extra,
  } as never);
  appendEvent(
    tx,
    row.projectId,
    {
      type: opts.event,
      actor: opts.actor,
      payload: {
        ref,
        ...(row.factKey !== undefined ? { key: row.factKey } : {}),
        from: row.lifecycleStatus,
        to,
        ...opts.payload,
      },
    },
    opts.now,
  );
  return row.version + 1;
}

export function transitionMemory(tx: Executor, row: MemoryRow, to: LifecycleStatus, opts: TransitionOptions): number {
  return transitionEntity(tx, 'memory', row, to, opts);
}
