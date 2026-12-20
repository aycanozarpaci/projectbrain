import { and, count, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { tables } from '@projectbrain/db';
import { TASK_STATUSES, type TaskStatus, type TaskView } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { dependencyMap } from './tasks.js';
import { criteriaOf, evidenceView, taskView } from './views.js';

/**
 * The task board, a page at a time: each column holds its most recently updated tasks up to a
 * limit, with the real count beside it, so a page costs the same with 50 tasks or 50,000.
 */

export const BOARD_PAGE = 10;
/** Most cards one column shows, however often "load more" is used. */
export const BOARD_MAX = 500;

export interface BoardFilter {
  /** Words in the title or description, or a reference such as T-12. */
  text?: string;
  phaseId?: number;
  /** Who created the task. */
  createdBy?: string;
  /** Only tasks that need a person's review. */
  review?: boolean;
}

export interface BoardCard {
  task: TaskView;
  /** Acceptance criteria with evidence in the current round, and how many there are. */
  met: number;
  total: number;
}

export interface BoardColumn {
  status: TaskStatus;
  /** Tasks in this column that match the filter. */
  total: number;
  cards: BoardCard[];
}

export interface Board {
  columns: BoardColumn[];
  /** Tasks in the project, before the filter. */
  all: number;
  /** Tasks that match the filter, in every column. */
  matching: number;
}

const t = tables.tasks;

/** LIKE pattern for a literal piece of text: %, _ and the escape character match only themselves. */
function contains(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function conditions(ctx: ProjectContext, filter: BoardFilter): SQL[] {
  const where: SQL[] = [eq(t.projectId, ctx.projectId)];
  const text = filter.text?.trim();
  if (text) {
    const ref = /^T-(\d+)$/i.exec(text);
    const pattern = contains(text);
    const words = sql`(${t.title} LIKE ${pattern} ESCAPE '\\' OR ${t.description} LIKE ${pattern} ESCAPE '\\')`;
    where.push(ref ? sql`(${t.id} = ${Number(ref[1])} OR ${words})` : words);
  }
  if (filter.phaseId !== undefined) where.push(eq(t.phaseId, filter.phaseId));
  if (filter.createdBy) where.push(eq(t.createdBy, filter.createdBy));
  if (filter.review) where.push(eq(t.requiresReview, true));
  return where;
}

/** Columns in board order; `limits` says how many cards each shows (default BOARD_PAGE). */
export function taskBoard(ctx: ProjectContext, opts: { filter?: BoardFilter; limits?: Partial<Record<TaskStatus, number>> } = {}): Board {
  const filter = opts.filter ?? {};
  const where = conditions(ctx, filter);
  const counts = new Map<TaskStatus, number>(
    ctx.db
      .select({ status: t.status, n: count() })
      .from(t)
      .where(and(...where))
      .groupBy(t.status)
      .all()
      .map((r) => [r.status, r.n]),
  );
  const all = ctx.db.select({ n: count() }).from(t).where(eq(t.projectId, ctx.projectId)).get()?.n ?? 0;

  const rows = TASK_STATUSES.map((status) => {
    const limit = Math.min(Math.max(opts.limits?.[status] ?? BOARD_PAGE, 1), BOARD_MAX);
    const total = counts.get(status) ?? 0;
    const list = total === 0 ? [] : ctx.db.select().from(t).where(and(...where, eq(t.status, status))).orderBy(desc(t.updatedAt), desc(t.id)).limit(limit).all();
    return { status, total, list };
  });

  // One query for the evidence of every shown card, instead of one task detail per card.
  const shown = rows.flatMap((r) => r.list);
  const evidence = shown.length === 0 ? [] : ctx.db.select().from(tables.taskEvidence).where(inArray(tables.taskEvidence.taskId, shown.map((r) => r.id))).all();
  const byTask = new Map<number, typeof evidence>();
  for (const e of evidence) byTask.set(e.taskId, [...(byTask.get(e.taskId) ?? []), e]);
  const deps = dependencyMap(ctx.db, ctx.projectId);

  const columns = rows.map(({ status, total, list }) => ({
    status,
    total,
    cards: list.map((r) => {
      const criteria = criteriaOf(r);
      const current = (byTask.get(r.id) ?? []).filter((e) => e.round === r.evidenceRound).map((e) => evidenceView(e, r.evidenceRound));
      const met = r.status === 'done' ? criteria.length : criteria.filter((_c, i) => current.some((e) => e.criteria === null || e.criteria.includes(i + 1))).length;
      return { task: taskView(r, deps.get(r.id)), met, total: criteria.length };
    }),
  }));
  return { columns, all, matching: [...counts.values()].reduce((a, b) => a + b, 0) };
}

/** Who created tasks in this project, for the filter's agent list. */
export function taskCreators(ctx: ProjectContext): string[] {
  return ctx.db
    .selectDistinct({ by: t.createdBy })
    .from(t)
    .where(eq(t.projectId, ctx.projectId))
    .orderBy(t.createdBy)
    .all()
    .map((r) => r.by);
}
