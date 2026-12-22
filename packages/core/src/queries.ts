import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { tables } from '@projectbrain/db';
import {
  canonicalJson,
  formatRef,
  LIFECYCLE_STATUSES,
  PbError,
  type ApprovalStatus,
  type ApprovalView,
  type DecisionView,
  type ImportView,
  type LifecycleStatus,
  type MemoryView,
  type RuleView,
  type TaskDetail, msg } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { getLifecycleRow } from './memory-store.js';
import { getImport } from './imports.js';
import { getTaskDetail } from './tasks.js';
import { sha256 } from './util.js';
import { approvalView, decisionView, memoryView, ruleView } from './views.js';

/** Statuses shown by default: what is current or waiting for a decision. */
export const CURRENT_STATUSES: readonly LifecycleStatus[] = ['proposed', 'active', 'stale'];

function statusFilter(statuses: readonly LifecycleStatus[] | 'all' | undefined): LifecycleStatus[] {
  if (statuses === 'all') return [...LIFECYCLE_STATUSES];
  return [...(statuses ?? CURRENT_STATUSES)];
}

export function listDecisions(ctx: ProjectContext, statuses?: readonly LifecycleStatus[] | 'all'): DecisionView[] {
  const t = tables.decisions;
  return ctx.db
    .select()
    .from(t)
    .where(and(eq(t.projectId, ctx.projectId), inArray(t.lifecycleStatus, statusFilter(statuses))))
    .orderBy(asc(t.id))
    .all()
    .map(decisionView);
}

export function listRules(ctx: ProjectContext, statuses?: readonly LifecycleStatus[] | 'all'): RuleView[] {
  const t = tables.rules;
  return ctx.db
    .select()
    .from(t)
    .where(and(eq(t.projectId, ctx.projectId), inArray(t.lifecycleStatus, statusFilter(statuses))))
    .orderBy(asc(t.id))
    .all()
    .map(ruleView);
}

export function listMemory(ctx: ProjectContext, statuses?: readonly LifecycleStatus[] | 'all'): MemoryView[] {
  const t = tables.memoryEntries;
  return ctx.db
    .select()
    .from(t)
    .where(and(eq(t.projectId, ctx.projectId), inArray(t.lifecycleStatus, statusFilter(statuses))))
    .orderBy(asc(t.id))
    .all()
    .map((r) => memoryView(ctx.db, r));
}

export function getDecision(ctx: ProjectContext, id: number): DecisionView {
  return decisionView(getLifecycleRow(ctx.db, 'decision', ctx.projectId, id));
}

export function getRule(ctx: ProjectContext, id: number): RuleView {
  return ruleView(getLifecycleRow(ctx.db, 'rule', ctx.projectId, id));
}

export function getMemoryEntry(ctx: ProjectContext, id: number): MemoryView {
  return memoryView(ctx.db, getLifecycleRow(ctx.db, 'memory', ctx.projectId, id));
}

export function listApprovals(ctx: ProjectContext, statuses: readonly ApprovalStatus[] = ['pending']): ApprovalView[] {
  const t = tables.approvalRequests;
  return ctx.db
    .select()
    .from(t)
    .where(and(eq(t.projectId, ctx.projectId), inArray(t.status, [...statuses])))
    .orderBy(asc(t.id))
    .all()
    .map(approvalView);
}

export interface ApprovalDetail {
  approval: ApprovalView;
  target: DecisionView | RuleView | MemoryView | TaskDetail | ImportView;
  /** For a superseding decision: the decision it would replace. */
  replaces: DecisionView | null;
  /** For a memory entry proposed with the key of a stale one: the entry it would replace. */
  replacesMemory: MemoryView | null;
}

export function getApproval(ctx: ProjectContext, id: number): ApprovalDetail {
  const row = ctx.db.select().from(tables.approvalRequests).where(eq(tables.approvalRequests.id, id)).get();
  if (row === undefined || row.projectId !== ctx.projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('approval', id) }));
  const approval = approvalView(row);
  switch (row.targetType) {
    case 'decision': {
      const target = getDecision(ctx, row.targetId);
      const replaces = target.supersedes === null ? null : getDecision(ctx, Number(target.supersedes.slice(2)));
      return { approval, target, replaces, replacesMemory: null };
    }
    case 'rule':
      return { approval, target: getRule(ctx, row.targetId), replaces: null, replacesMemory: null };
    case 'memory': {
      const target = getMemoryEntry(ctx, row.targetId);
      return { approval, target, replaces: null, replacesMemory: target.replaces === null ? null : getMemoryEntry(ctx, Number(target.replaces.slice(2))) };
    }
    case 'task':
      return { approval, target: getTaskDetail(ctx, row.targetId), replaces: null, replacesMemory: null };
    case 'import':
      return { approval, target: getImport(ctx, row.targetId), replaces: null, replacesMemory: null };
  }
}

/**
 * Identifies exactly what a screen showed for a request: its content and the state it depends on,
 * such as the status of the tasks an import touches. Compute it from the same detail the screen is
 * made of; `approve` refuses when the request does not look like that any more. Tasks that wait
 * for a reviewed task are left out: they change on their own and approving does not touch them.
 */
export function approvalDigest(d: ApprovalDetail): string {
  return sha256(canonicalJson('gate' in d.target ? { ...d, target: { ...d.target, dependents: [] } } : d));
}

export interface EventView {
  seq: number;
  type: string;
  actor: string;
  payload: unknown;
  createdAt: string;
}

export function eventView(r: typeof tables.events.$inferSelect): EventView {
  let payload: unknown;
  try {
    payload = JSON.parse(r.payload);
  } catch {
    payload = r.payload;
  }
  return { seq: r.seq, type: r.type, actor: r.actor, payload, createdAt: r.createdAt };
}

/** The newest journal events first. Read-only. */
export function listEvents(ctx: ProjectContext, opts: { limit?: number } = {}): EventView[] {
  const e = tables.events;
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);
  return ctx.db
    .select()
    .from(e)
    .where(eq(e.projectId, ctx.projectId))
    .orderBy(desc(e.seq))
    .limit(limit)
    .all()
    .map(eventView);
}
