import { and, eq, sql } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Executor } from '@projectbrain/db';
import { VersionConflictError } from '@projectbrain/shared';

type VersionedTable = SQLiteTable & { id: SQLiteColumn; version: SQLiteColumn };

/**
 * Optimistic concurrency: updates the row only if it is still at `expectedVersion` and bumps
 * the version. Otherwise throws VersionConflictError and changes nothing.
 */
export function updateVersioned<T extends VersionedTable>(
  tx: Executor,
  table: T,
  entity: string,
  id: number,
  expectedVersion: number,
  set: Partial<T['$inferInsert']>,
): void {
  const result = tx
    .update(table)
    .set({ ...set, version: sql`${table.version} + 1` } as never)
    .where(and(eq(table.id, id), eq(table.version, expectedVersion)))
    .run();
  if (result.changes === 0) {
    const current = (tx as unknown as { select: Executor['select'] })
      .select({ v: table.version })
      .from(table as SQLiteTable)
      .where(eq(table.id, id))
      .get() as { v: number } | undefined;
    throw new VersionConflictError(entity, id, expectedVersion, current?.v);
  }
}
