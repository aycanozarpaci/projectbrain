import { and, asc, count, eq } from 'drizzle-orm';
import { tables, type Executor } from '@projectbrain/db';
import { formatRef, PbError, TASK_STATUSES, type PhaseView, type TaskStatus, msg } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import type { PhaseRow } from './views.js';

/** Phases are read here; changing them is a human-only action in core/trusted. */

export function getPhaseRow(tx: Executor, projectId: number, id: number): PhaseRow {
  const row = tx.select().from(tables.phases).where(eq(tables.phases.id, id)).get();
  if (row === undefined || row.projectId !== projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('phase', id) }));
  return row;
}

export function phaseViews(tx: Executor, projectId: number, rows: PhaseRow[]): PhaseView[] {
  const counts = new Map<number, Record<TaskStatus, number>>();
  for (const r of rows) counts.set(r.id, Object.fromEntries(TASK_STATUSES.map((s) => [s, 0])) as Record<TaskStatus, number>);
  const t = tables.tasks;
  for (const g of tx.select({ phaseId: t.phaseId, status: t.status, n: count() }).from(t).where(eq(t.projectId, projectId)).groupBy(t.phaseId, t.status).all()) {
    const c = g.phaseId === null ? undefined : counts.get(g.phaseId);
    if (c) c[g.status] = g.n;
  }
  // Where an imported phase came from, and whether that file changed since (as of the last check).
  const sources = new Map<number, { path: string; changed: boolean }>();
  if (rows.some((r) => r.key !== null)) {
    const ii = tables.importItems;
    const sf = tables.sourceFiles;
    const linked = tx
      .select({ phaseId: ii.targetId, path: ii.sourcePath, captured: ii.sha256AtCapture, current: sf.sha256, status: sf.status })
      .from(ii)
      .leftJoin(sf, and(eq(sf.projectId, ii.projectId), eq(sf.path, ii.sourcePath)))
      .where(and(eq(ii.projectId, projectId), eq(ii.kind, 'phase')))
      .all();
    for (const l of linked) {
      if (l.path === null) continue;
      sources.set(l.phaseId, { path: l.path, changed: l.status === 'deleted' || (l.current !== null && l.captured !== null && l.current !== l.captured) });
    }
  }
  return rows.map((r) => {
    const tasks = counts.get(r.id)!;
    const total = Object.values(tasks).reduce((a, b) => a + b, 0);
    const started = tasks.in_progress + tasks.in_review + tasks.done + tasks.blocked > 0;
    const derived: PhaseView['status'] = total === 0 ? 'empty' : tasks.done === total ? 'done' : started ? 'active' : 'planned';
    const status: PhaseView['status'] = r.state === null ? derived : r.state === 'in_progress' ? 'active' : r.state;
    const source = sources.get(r.id);
    return {
      ref: formatRef('phase', r.id),
      name: r.name,
      description: r.description,
      position: r.position,
      requiresReview: r.requiresReview,
      status,
      key: r.key,
      state: r.state,
      stateNote: r.stateNote,
      source: source?.path ?? null,
      sourceChanged: source?.changed ?? false,
      tasks,
      createdBy: r.createdBy,
      version: r.version,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
}

export function listPhases(ctx: ProjectContext): PhaseView[] {
  const rows = ctx.db.select().from(tables.phases).where(eq(tables.phases.projectId, ctx.projectId)).orderBy(asc(tables.phases.position), asc(tables.phases.id)).all();
  return phaseViews(ctx.db, ctx.projectId, rows);
}

export function getPhase(ctx: ProjectContext, id: number): PhaseView {
  return phaseViews(ctx.db, ctx.projectId, [getPhaseRow(ctx.db, ctx.projectId, id)])[0]!;
}
