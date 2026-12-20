import { and, count, eq } from 'drizzle-orm';
import { appendEvent, tables, verifyJournal, writeTransaction } from '@projectbrain/db';
import {
  LIFECYCLE_STATUSES,
  TASK_STATUSES,
  type InitResult,
  type LifecycleStatus,
  type StatusResult,
  type TaskStatus,
} from '@projectbrain/shared';
import { createOrOpenProject, DB_RELATIVE_PATH, type ProjectContext } from './context.js';
import { applyDiscovery } from './discovery/apply.js';
import { runDiscovery, type DiscoveryOptions } from './discovery/run.js';
import { checkFreshness } from './freshness.js';
import { quickJournalCheck } from './journal-check.js';
import { recordLanguageOf } from './record-language.js';
import { summarizeStack } from './stack.js';
import { nowIso } from './util.js';

/**
 * `projectbrain init`: creates or opens the project, runs safe discovery and reconciles the
 * result. Safe to run again at any time.
 */
export function initProject(rootDir: string, options: DiscoveryOptions = {}): { ctx: ProjectContext; result: InitResult } {
  const { ctx, created } = createOrOpenProject(rootDir);
  try {
    // Discovery reads files before the write transaction starts, so the lock is held briefly.
    const discovery = runDiscovery(ctx.reader, options);
    const now = nowIso();
    const result = writeTransaction(ctx.db, (tx) => {
      const counts = applyDiscovery(tx, ctx.projectId, discovery, now, recordLanguageOf(tx, ctx.projectId));
      const freshness = checkFreshness(tx, ctx.projectId, ctx.reader, now, 'discovery');
      tx.update(tables.projects).set({ lastInitAt: now }).where(eq(tables.projects.id, ctx.projectId)).run();
      appendEvent(
        tx,
        ctx.projectId,
        {
          type: 'discovery.completed',
          actor: 'discovery',
          payload: { ...counts, sources: discovery.sources.length, skipped: discovery.skipped },
        },
        now,
      );
      const res: InitResult = {
        root: ctx.root,
        database: DB_RELATIVE_PATH,
        created,
        stack: summarizeStack(tx, ctx.projectId),
        facts: { ...counts, stale: counts.stale + freshness.newlyStale.length },
        sources: { tracked: discovery.sources.length, deleted: freshness.deletedSources.length },
        skipped: discovery.skipped,
      };
      return res;
    });
    return { ctx, result };
  } catch (err) {
    ctx.close();
    throw err;
  }
}

export function countMemoryByLifecycle(ctx: ProjectContext): Record<LifecycleStatus, number> {
  const me = tables.memoryEntries;
  const out = Object.fromEntries(LIFECYCLE_STATUSES.map((s) => [s, 0])) as Record<LifecycleStatus, number>;
  for (const row of ctx.db
    .select({ s: me.lifecycleStatus, n: count() })
    .from(me)
    .where(eq(me.projectId, ctx.projectId))
    .groupBy(me.lifecycleStatus)
    .all()) {
    out[row.s] = row.n;
  }
  return out;
}

export type ProjectSummary = Omit<StatusResult, 'freshness'> & { uid: string };

/**
 * Counts and the journal check without the freshness check: reads only, never writes. The
 * journal check resumes from the last one in this process (see journal-check.ts).
 */
export function getSummary(ctx: ProjectContext): ProjectSummary {
  const project = ctx.db.select().from(tables.projects).where(eq(tables.projects.id, ctx.projectId)).get();
  return {
    project: { name: ctx.projectName, root: ctx.root },
    uid: ctx.uid,
    lastInitAt: project?.lastInitAt ?? null,
    lastCheckAt: project?.lastCheckAt ?? null,
    stack: summarizeStack(ctx.db, ctx.projectId),
    memory: countMemoryByLifecycle(ctx),
    ...countWork(ctx),
    journal: quickJournalCheck(ctx),
  };
}

/** `projectbrain status`: runs the freshness check, then reports counts and the journal check. */
export function getStatus(ctx: ProjectContext): StatusResult {
  const now = nowIso();
  const freshness = writeTransaction(ctx.db, (tx) => checkFreshness(tx, ctx.projectId, ctx.reader, now));
  const project = ctx.db.select().from(tables.projects).where(eq(tables.projects.id, ctx.projectId)).get();
  return {
    project: { name: ctx.projectName, root: ctx.root },
    lastInitAt: project?.lastInitAt ?? null,
    lastCheckAt: project?.lastCheckAt ?? null,
    stack: summarizeStack(ctx.db, ctx.projectId),
    memory: countMemoryByLifecycle(ctx),
    freshness,
    ...countWork(ctx),
    journal: verifyJournal(ctx.db, ctx.projectId),
  };
}

function countWork(ctx: ProjectContext): Pick<StatusResult, 'tasks' | 'questions' | 'approvals' | 'decisions' | 'rules'> {
  const { db, projectId } = ctx;
  const t = tables.tasks;
  const tasks = Object.fromEntries(TASK_STATUSES.map((s) => [s, 0])) as Record<TaskStatus, number>;
  for (const row of db.select({ s: t.status, n: count() }).from(t).where(eq(t.projectId, projectId)).groupBy(t.status).all()) {
    tasks[row.s] = row.n;
  }
  const q = tables.questions;
  const openQ = and(eq(q.projectId, projectId), eq(q.status, 'open'));
  const n = (r: { n: number } | undefined) => r?.n ?? 0;
  const a = tables.approvalRequests;
  const d = tables.decisions;
  const r = tables.rules;
  return {
    tasks,
    questions: {
      open: n(db.select({ n: count() }).from(q).where(openQ).get()),
      blocking: n(db.select({ n: count() }).from(q).where(and(openQ, eq(q.blocking, true))).get()),
    },
    approvals: { pending: n(db.select({ n: count() }).from(a).where(and(eq(a.projectId, projectId), eq(a.status, 'pending'))).get()) },
    decisions: { active: n(db.select({ n: count() }).from(d).where(and(eq(d.projectId, projectId), eq(d.lifecycleStatus, 'active'))).get()) },
    rules: {
      active: n(db.select({ n: count() }).from(r).where(and(eq(r.projectId, projectId), eq(r.lifecycleStatus, 'active'))).get()),
      mandatory: n(
        db.select({ n: count() }).from(r).where(and(eq(r.projectId, projectId), eq(r.lifecycleStatus, 'active'), eq(r.severity, 'mandatory'))).get(),
      ),
    },
  };
}
