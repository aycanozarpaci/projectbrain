import { and, asc, eq, inArray } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction, type Executor } from '@projectbrain/db';
import {
  ActorSchema,
  AddTaskInput,
  EvidenceInput,
  ExpectedVersion,
  formatRef,
  parseInput,
  PbError,
  TASK_STATUSES,
  UpdateTaskInput,
  type EvidenceView,
  type GateReport,
  type NextResult,
  type TaskDetail,
  type TaskStatus,
  type TaskView, msg } from '@projectbrain/shared';
import { z } from 'zod';
import type { ProjectContext } from './context.js';
import { rec, recordLanguageOf, renderRecord } from './record-language.js';
import { nowIso } from './util.js';
import { updateVersioned } from './versioning.js';
import { criteriaOf, evidenceView, taskView, type EvidenceRow, type QuestionRow, type TaskRow } from './views.js';

/**
 * Allowed task moves. On top of these:
 * - `in_progress` needs every dependency done;
 * - `in_review` and `done` need the completion gate (`evaluateGate`);
 * - a task that requires review reaches `done` only through a person's approval (core/trusted);
 * - `done -> in_progress` reopens a task and starts a new evidence round.
 */
export const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  backlog: ['ready', 'blocked'],
  ready: ['in_progress', 'backlog', 'blocked'],
  in_progress: ['blocked', 'in_review', 'ready', 'done'],
  blocked: ['ready', 'in_progress', 'backlog'],
  in_review: ['in_progress', 'done'],
  done: ['in_progress'],
};

const t = tables.tasks;
const deps = tables.taskDependencies;

export function getTaskRow(tx: Executor, projectId: number, id: number): TaskRow {
  const row = tx.select().from(t).where(eq(t.id, id)).get();
  if (row === undefined || row.projectId !== projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('task', id) }));
  return row;
}

/** task id -> ids it depends on, for the whole project. */
export function dependencyMap(tx: Executor, projectId: number): Map<number, number[]> {
  const map = new Map<number, number[]>();
  for (const d of tx.select().from(deps).where(eq(deps.projectId, projectId)).all()) {
    const list = map.get(d.taskId) ?? [];
    list.push(d.dependsOnId);
    map.set(d.taskId, list);
  }
  return map;
}

function dependenciesOf(tx: Executor, taskId: number): number[] {
  return tx
    .select({ id: deps.dependsOnId })
    .from(deps)
    .where(eq(deps.taskId, taskId))
    .all()
    .map((r) => r.id);
}

function viewOf(tx: Executor, row: TaskRow): TaskView {
  return taskView(row, dependenciesOf(tx, row.id));
}

export function getTask(ctx: ProjectContext, id: number): TaskView {
  return viewOf(ctx.db, getTaskRow(ctx.db, ctx.projectId, id));
}

export function listTasks(ctx: ProjectContext, statuses?: readonly TaskStatus[]): TaskView[] {
  const where = statuses && statuses.length > 0 ? and(eq(t.projectId, ctx.projectId), inArray(t.status, [...statuses])) : eq(t.projectId, ctx.projectId);
  const map = dependencyMap(ctx.db, ctx.projectId);
  return ctx.db.select().from(t).where(where).orderBy(asc(t.id)).all().map((r) => taskView(r, map.get(r.id)));
}

function phaseRequiresReview(tx: Executor, projectId: number, phaseId: number): boolean {
  const phase = tx.select().from(tables.phases).where(eq(tables.phases.id, phaseId)).get();
  if (phase === undefined || phase.projectId !== projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('phase', phaseId) }));
  return phase.requiresReview;
}

/**
 * Adds "taskId depends on each of `dependsOn`", rejecting self-dependencies and cycles. Runs
 * inside the caller's write transaction, so the cycle check sees every committed edge.
 */
function insertDependencies(tx: Executor, projectId: number, taskId: number, dependsOn: readonly number[], actor: string, now: string): number[] {
  const map = dependencyMap(tx, projectId);
  const existing = new Set(map.get(taskId) ?? []);
  const added: number[] = [];
  for (const target of [...new Set(dependsOn)]) {
    const ref = formatRef('task', taskId);
    getTaskRow(tx, projectId, target);
    if (target === taskId) throw new PbError('DEPENDENCY_CYCLE', msg('{ref} cannot depend on itself', { ref }), { ref });
    if (existing.has(target)) continue;
    // A cycle exists if `target` already (transitively) depends on `taskId`.
    const path = findPath(map, target, taskId);
    if (path !== null) {
      const cycle = [taskId, ...path].map((id) => formatRef('task', id));
      throw new PbError('DEPENDENCY_CYCLE', msg('{ref} cannot depend on {target}: that would create the cycle {cycle}', { ref, target: formatRef('task', target), cycle: cycle.join(' -> ') }), {
        cycle,
      });
    }
    tx.insert(deps).values({ projectId, taskId, dependsOnId: target, createdBy: actor, createdAt: now }).run();
    map.set(taskId, [...(map.get(taskId) ?? []), target]);
    existing.add(target);
    added.push(target);
  }
  return added;
}

/** Depth-first search along dependency edges; returns the path from `from` to `to`, or null. */
export function findPath(map: ReadonlyMap<number, readonly number[]>, from: number, to: number): number[] | null {
  const seen = new Set<number>();
  const stack: Array<{ node: number; path: number[] }> = [{ node: from, path: [from] }];
  while (stack.length > 0) {
    const { node, path } = stack.pop()!;
    if (node === to) return path;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const next of map.get(node) ?? []) stack.push({ node: next, path: [...path, next] });
  }
  return null;
}

export function addTask(ctx: ProjectContext, input: unknown, actorInput: string): TaskView {
  const data = parseInput(AddTaskInput, input);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const fromPhase = data.phaseId === undefined ? false : phaseRequiresReview(tx, ctx.projectId, data.phaseId);
    const row = tx
      .insert(t)
      .values({
        projectId: ctx.projectId,
        title: data.title,
        description: data.description ?? null,
        status: data.status,
        acceptanceCriteria: JSON.stringify(data.acceptanceCriteria),
        phaseId: data.phaseId ?? null,
        requiresReview: data.requiresReview === true || fromPhase,
        createdBy: actor,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const added = insertDependencies(tx, ctx.projectId, row.id, data.dependsOn, actor, now);
    appendEvent(
      tx,
      ctx.projectId,
      {
        type: 'task.created',
        actor,
        payload: {
          ref: formatRef('task', row.id),
          status: row.status,
          phase: data.phaseId === undefined ? null : formatRef('phase', data.phaseId),
          dependsOn: added.map((id) => formatRef('task', id)),
          requiresReview: row.requiresReview,
        },
      },
      now,
    );
    return taskView(row, added);
  });
}

// ---------------------------------------------------------------------------
// Completion gate
// ---------------------------------------------------------------------------

function evidenceRows(tx: Executor, taskId: number): EvidenceRow[] {
  return tx.select().from(tables.taskEvidence).where(eq(tables.taskEvidence.taskId, taskId)).orderBy(asc(tables.taskEvidence.id)).all();
}

/** Reads what a task waits for. */
function waitsFor(tx: Executor, projectId: number, row: TaskRow) {
  const depIds = dependenciesOf(tx, row.id);
  const q = tables.questions;
  return {
    dependencies: depIds.length === 0 ? [] : tx.select().from(t).where(inArray(t.id, depIds)).orderBy(asc(t.id)).all(),
    questions: tx
      .select()
      .from(q)
      .where(and(eq(q.projectId, projectId), eq(q.taskId, row.id), eq(q.status, 'open'), eq(q.blocking, true)))
      .orderBy(asc(q.id))
      .all(),
  };
}

/** The part of the gate that no task may skip, with or without review: open dependencies and blocking questions. */
export function blockersFrom(dependencies: readonly TaskRow[], blockingQuestions: ReadonlyArray<{ id: number; text: string }>): string[] {
  return [
    ...dependencies.filter((d) => d.status !== 'done').map((d) => msg('depends on {ref} ({status}): {title}', { ref: formatRef('task', d.id), status: d.status, title: d.title })),
    ...blockingQuestions.map((open) => msg('blocking question {ref} is open: {text}', { ref: formatRef('question', open.id), text: open.text })),
  ];
}

/** What the gates of many tasks look at, by task id, each list in id order. */
export interface GateData {
  dependencies: Map<number, TaskRow[]>;
  questions: Map<number, QuestionRow[]>;
  evidence: Map<number, EvidenceRow[]>;
}

/** Reads the gate data of many tasks at once: a few queries, however many tasks there are. */
export function gateData(tx: Executor, projectId: number, ids: readonly number[]): GateData {
  const data: GateData = { dependencies: new Map(), questions: new Map(), evidence: new Map() };
  const add = <T>(map: Map<number, T[]>, id: number, value: T) => {
    const list = map.get(id);
    if (list === undefined) map.set(id, [value]);
    else list.push(value);
  };
  const { taskDependencies: d, questions: q, taskEvidence: e } = tables;
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    for (const r of tx.select({ taskId: d.taskId, task: t }).from(d).innerJoin(t, eq(t.id, d.dependsOnId)).where(inArray(d.taskId, chunk)).orderBy(asc(t.id)).all()) add(data.dependencies, r.taskId, r.task);
    for (const r of tx.select().from(q).where(and(eq(q.projectId, projectId), inArray(q.taskId, chunk), eq(q.status, 'open'), eq(q.blocking, true))).orderBy(asc(q.id)).all()) add(data.questions, r.taskId!, r);
    for (const r of tx.select().from(e).where(inArray(e.taskId, chunk)).orderBy(asc(e.id)).all()) add(data.evidence, r.taskId, r);
  }
  return data;
}

/**
 * What stands between a task and completion. Evidence is an attestation: the gate checks that it
 * was recorded, not that it is true (PROJECT_SPEC "Threat model").
 */
export function evaluateGate(tx: Executor, projectId: number, row: TaskRow): GateReport {
  const { dependencies, questions } = waitsFor(tx, projectId, row);
  return gateFrom(row, evidenceRows(tx, row.id), dependencies, questions);
}

/**
 * The gate from data already read: the task's evidence (any round), the tasks it depends on and
 * its open blocking questions, each in id order. Lets checks over many tasks read in bulk.
 */
export function gateFrom(row: TaskRow, evidence: readonly EvidenceRow[], dependencies: readonly TaskRow[], blockingQuestions: ReadonlyArray<{ id: number; text: string }>): GateReport {
  const unmet: string[] = [];
  const criteria = criteriaOf(row);
  const current = evidence.filter((e) => e.round === row.evidenceRound).map((e) => evidenceView(e, row.evidenceRound));
  const coverage = criteria.map((text, i) => ({
    index: i + 1,
    text,
    evidence: current.filter((e) => e.criteria === null || e.criteria.includes(i + 1)).map((e) => e.ref),
  }));

  if (criteria.length === 0) unmet.push(msg('no acceptance criteria: agree on them and add them before finishing'));
  for (const c of coverage) if (c.evidence.length === 0) unmet.push(msg('no evidence for criterion {n}: {text}', { n: c.index, text: c.text }));
  unmet.push(...blockersFrom(dependencies, blockingQuestions));
  return { passed: unmet.length === 0, unmet, criteria: coverage };
}

function assertGate(tx: Executor, projectId: number, row: TaskRow, to: TaskStatus): void {
  const gate = evaluateGate(tx, projectId, row);
  if (!gate.passed) {
    const ref = formatRef('task', row.id);
    throw new PbError('GATE_FAILED', msg('{ref} cannot move to {to}: {unmet}', { ref, to, unmet: gate.unmet.join('; ') }), { ref, to, unmet: gate.unmet });
  }
}

function assertDependenciesDone(tx: Executor, row: TaskRow, to: TaskStatus): void {
  const depIds = dependenciesOf(tx, row.id);
  if (depIds.length === 0) return;
  const open = tx
    .select()
    .from(t)
    .where(inArray(t.id, depIds))
    .orderBy(asc(t.id))
    .all()
    .filter((d) => d.status !== 'done')
    .map((d) => `depends on ${formatRef('task', d.id)} (${d.status}): ${d.title}`);
  if (open.length > 0) {
    const ref = formatRef('task', row.id);
    throw new PbError('GATE_FAILED', msg('{ref} cannot move to {to}: {unmet}', { ref, to, unmet: open.join('; ') }), { ref, to, unmet: open });
  }
}

// ---------------------------------------------------------------------------
// Review requests (created and withdrawn here; resolved only in core/trusted)
// ---------------------------------------------------------------------------

export function pendingReviewRequest(tx: Executor, taskId: number) {
  const a = tables.approvalRequests;
  return tx
    .select()
    .from(a)
    .where(and(eq(a.targetType, 'task'), eq(a.targetId, taskId), eq(a.status, 'pending')))
    .get();
}

export function requestReview(tx: Executor, row: TaskRow, actor: string, now: string): void {
  if (pendingReviewRequest(tx, row.id) !== undefined) return;
  const request = tx
    .insert(tables.approvalRequests)
    .values({
      projectId: row.projectId,
      targetType: 'task',
      targetId: row.id,
      action: 'review',
      summary: renderRecord(recordLanguageOf(tx, row.projectId), rec('Review {ref}: {title}', { ref: formatRef('task', row.id), title: row.title })),
      status: 'pending',
      requestedBy: actor,
      createdAt: now,
    })
    .returning()
    .get();
  appendEvent(
    tx,
    row.projectId,
    { type: 'approval.requested', actor, payload: { ref: formatRef('approval', request.id), target: formatRef('task', row.id), action: 'review' } },
    now,
  );
}

function withdrawReview(tx: Executor, taskId: number, actor: string, now: string): void {
  const pending = pendingReviewRequest(tx, taskId);
  if (pending === undefined) return;
  updateVersioned(tx, tables.approvalRequests, 'approval', pending.id, pending.version, {
    status: 'withdrawn',
    resolvedBy: actor,
    resolvedAt: now,
  });
  appendEvent(
    tx,
    pending.projectId,
    { type: 'approval.withdrawn', actor, payload: { ref: formatRef('approval', pending.id), target: formatRef('task', taskId) } },
    now,
  );
}

/**
 * Tasks moved to in_review before every review filed a request (a review asked for but not
 * required filed none) sit in review with nobody asked. This files the missing requests, so they
 * reach the person's queue; it is run by the person's own `projectbrain review`. Returns the
 * task refs it filed a request for.
 */
export function requestMissingReviews(ctx: ProjectContext, actorInput: string): string[] {
  const actor = parseInput(ActorSchema, actorInput);
  return writeTransaction(ctx.db, (tx) => {
    const now = nowIso();
    const filed: string[] = [];
    const rows = tx.select().from(t).where(and(eq(t.projectId, ctx.projectId), eq(t.status, 'in_review'))).orderBy(asc(t.id)).all();
    for (const row of rows) {
      if (pendingReviewRequest(tx, row.id) !== undefined) continue;
      requestReview(tx, row, actor, now);
      filed.push(formatRef('task', row.id));
    }
    return filed;
  });
}

// ---------------------------------------------------------------------------
// Moves and edits
// ---------------------------------------------------------------------------

export function moveTask(ctx: ProjectContext, id: number, toInput: string, expectedVersionInput: number, actorInput: string): TaskView {
  const to = parseInput(z.enum(TASK_STATUSES), toInput);
  const expectedVersion = parseInput(ExpectedVersion, expectedVersionInput);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const row = getTaskRow(tx, ctx.projectId, id);
    const ref = formatRef('task', id);
    if (row.version !== expectedVersion) {
      // Checked before the transition so a stale writer learns about the conflict, not a misleading transition error.
      updateVersioned(tx, t, 'task', id, expectedVersion, {});
    }
    if (!TASK_TRANSITIONS[row.status].includes(to)) {
      throw new PbError('INVALID_TRANSITION', msg('{ref} cannot move from {from} to {to}; allowed: {allowed}', { ref, from: row.status, to, allowed: TASK_TRANSITIONS[row.status].join(', ') || 'none' }), {
        ref,
        from: row.status,
        to,
      });
    }

    const set: Partial<typeof t.$inferInsert> = { status: to, updatedAt: now };
    if (to === 'in_progress') {
      assertDependenciesDone(tx, row, to);
      if (row.status === 'in_review') withdrawReview(tx, id, actor, now);
      if (row.status === 'done') set.evidenceRound = row.evidenceRound + 1;
    }
    if (to === 'in_review') assertGate(tx, ctx.projectId, row, to);
    if (to === 'done') {
      if (row.requiresReview) {
        const pending = pendingReviewRequest(tx, id);
        throw new PbError(
          'REVIEW_REQUIRED',
          pending
            ? msg("{ref} waits for a person's review ({approval}); it becomes done when they approve it (\"projectbrain review\" in a terminal, or the dashboard)", { ref, approval: formatRef('approval', pending.id) })
            : msg("{ref} requires a person's review: move it to in_review; it becomes done only when a person approves it", { ref }),
          { ref, approval: pending ? formatRef('approval', pending.id) : null },
        );
      }
      assertGate(tx, ctx.projectId, row, to);
      // A review that was asked for but is not required can be skipped; the request is withdrawn.
      if (row.status === 'in_review') withdrawReview(tx, id, actor, now);
    }

    updateVersioned(tx, t, 'task', id, expectedVersion, set);
    appendEvent(tx, ctx.projectId, { type: 'task.status_changed', actor, payload: { ref, from: row.status, to } }, now);
    // In review means a person is asked: every task in review has a pending request in their queue.
    if (to === 'in_review') requestReview(tx, getTaskRow(tx, ctx.projectId, id), actor, now);
    return viewOf(tx, getTaskRow(tx, ctx.projectId, id));
  });
}

export function editTask(ctx: ProjectContext, id: number, input: unknown, expectedVersionInput: number, actorInput: string): TaskView {
  const data = parseInput(UpdateTaskInput, input);
  const expectedVersion = parseInput(ExpectedVersion, expectedVersionInput);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const row = getTaskRow(tx, ctx.projectId, id);
    const ref = formatRef('task', id);
    const set: Partial<typeof t.$inferInsert> = { updatedAt: now };
    if (data.title !== undefined) set.title = data.title;
    if (data.description !== undefined) set.description = data.description;
    if (data.acceptanceCriteria !== undefined) {
      const changed = JSON.stringify(data.acceptanceCriteria) !== JSON.stringify(criteriaOf(row));
      if (changed && (row.status === 'in_review' || row.status === 'done')) {
        throw new PbError('INVALID_STATE', msg('{ref} is {status}; move it back to in_progress before changing its acceptance criteria', { ref, status: row.status }));
      }
      set.acceptanceCriteria = JSON.stringify(data.acceptanceCriteria);
      // Evidence was recorded against the old criteria.
      if (changed) set.evidenceRound = row.evidenceRound + 1;
    }
    if (data.phaseId !== undefined) {
      set.phaseId = data.phaseId;
      // Joining a phase that requires review makes the task require review; leaving it does not undo that.
      if (data.phaseId !== null && phaseRequiresReview(tx, ctx.projectId, data.phaseId)) set.requiresReview = true;
    }
    if (data.requiresReview === true) set.requiresReview = true;
    if (set.requiresReview === true && !row.requiresReview && row.status === 'in_review') {
      throw new PbError('INVALID_STATE', msg('{ref} is already in review; move it back to in_progress first', { ref }));
    }
    updateVersioned(tx, t, 'task', id, expectedVersion, set);
    appendEvent(
      tx,
      ctx.projectId,
      { type: 'task.updated', actor, payload: { ref, fields: Object.keys(data).filter((k) => (data as Record<string, unknown>)[k] !== undefined) } },
      now,
    );
    return viewOf(tx, getTaskRow(tx, ctx.projectId, id));
  });
}

export function addDependencies(ctx: ProjectContext, id: number, dependsOnInput: number[], expectedVersionInput: number, actorInput: string): TaskView {
  const dependsOn = parseInput(z.array(z.number().int().positive()).min(1).max(50), dependsOnInput);
  const expectedVersion = parseInput(ExpectedVersion, expectedVersionInput);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    getTaskRow(tx, ctx.projectId, id);
    const added = insertDependencies(tx, ctx.projectId, id, dependsOn, actor, now);
    updateVersioned(tx, t, 'task', id, expectedVersion, { updatedAt: now });
    appendEvent(
      tx,
      ctx.projectId,
      { type: 'task.dependencies_added', actor, payload: { ref: formatRef('task', id), dependsOn: added.map((d) => formatRef('task', d)) } },
      now,
    );
    return viewOf(tx, getTaskRow(tx, ctx.projectId, id));
  });
}

export function removeDependencies(ctx: ProjectContext, id: number, dependsOnInput: number[], expectedVersionInput: number, actorInput: string): TaskView {
  const dependsOn = parseInput(z.array(z.number().int().positive()).min(1).max(50), dependsOnInput);
  const expectedVersion = parseInput(ExpectedVersion, expectedVersionInput);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    getTaskRow(tx, ctx.projectId, id);
    const existing = new Set(dependenciesOf(tx, id));
    const missing = dependsOn.filter((d) => !existing.has(d));
    if (missing.length > 0) {
      throw new PbError('NOT_FOUND', msg('{ref} does not depend on {list}', { ref: formatRef('task', id), list: missing.map((d) => formatRef('task', d)).join(', ') }));
    }
    tx.delete(deps).where(and(eq(deps.taskId, id), inArray(deps.dependsOnId, dependsOn))).run();
    updateVersioned(tx, t, 'task', id, expectedVersion, { updatedAt: now });
    appendEvent(
      tx,
      ctx.projectId,
      { type: 'task.dependencies_removed', actor, payload: { ref: formatRef('task', id), dependsOn: dependsOn.map((d) => formatRef('task', d)) } },
      now,
    );
    return viewOf(tx, getTaskRow(tx, ctx.projectId, id));
  });
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

/** Records an attestation for the task's current evidence round. Append-only. */
export function submitEvidence(ctx: ProjectContext, id: number, input: unknown, actorInput: string): EvidenceView {
  const data = parseInput(EvidenceInput, input);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const row = getTaskRow(tx, ctx.projectId, id);
    const ref = formatRef('task', id);
    if (row.status !== 'in_progress') {
      throw new PbError('INVALID_STATE', msg('evidence is recorded while a task is in_progress; {ref} is {status}', { ref, status: row.status }));
    }
    const count = criteriaOf(row).length;
    const criteria = data.criteria === undefined ? null : [...new Set(data.criteria)].sort((a, b) => a - b);
    const outOfRange = (criteria ?? []).filter((c) => c > count);
    if (outOfRange.length > 0) {
      throw new PbError('VALIDATION', msg('{ref} has {count} acceptance criteria; there is no criterion {list}', { ref, count, list: outOfRange.join(', ') }));
    }
    const evidence = tx
      .insert(tables.taskEvidence)
      .values({
        projectId: ctx.projectId,
        taskId: id,
        round: row.evidenceRound,
        kind: data.kind,
        summary: data.summary,
        details: data.details ?? null,
        criteria: criteria === null ? null : JSON.stringify(criteria),
        createdBy: actor,
        createdAt: now,
      })
      .returning()
      .get();
    appendEvent(
      tx,
      ctx.projectId,
      { type: 'task.evidence_added', actor, payload: { ref: formatRef('evidence', evidence.id), task: ref, kind: data.kind, criteria } },
      now,
    );
    return evidenceView(evidence, row.evidenceRound);
  });
}

export function listEvidence(ctx: ProjectContext, id: number): EvidenceView[] {
  const row = getTaskRow(ctx.db, ctx.projectId, id);
  return evidenceRows(ctx.db, id).map((e) => evidenceView(e, row.evidenceRound));
}

// ---------------------------------------------------------------------------
// Detail and next
// ---------------------------------------------------------------------------

export function getTaskDetail(ctx: ProjectContext, id: number): TaskDetail {
  const tx = ctx.db;
  const row = getTaskRow(tx, ctx.projectId, id);
  const link = (r: TaskRow) => ({ ref: formatRef('task', r.id), title: r.title, status: r.status });
  const depIds = dependenciesOf(tx, id);
  const dependentIds = tx
    .select({ id: deps.taskId })
    .from(deps)
    .where(eq(deps.dependsOnId, id))
    .all()
    .map((r) => r.id);
  const phase = row.phaseId === null ? undefined : tx.select().from(tables.phases).where(eq(tables.phases.id, row.phaseId)).get();
  const pending = pendingReviewRequest(tx, id);
  return {
    task: taskView(row, depIds),
    phase: phase === undefined ? null : { ref: formatRef('phase', phase.id), name: phase.name },
    dependsOn: depIds.length === 0 ? [] : tx.select().from(t).where(inArray(t.id, depIds)).orderBy(asc(t.id)).all().map(link),
    dependents: dependentIds.length === 0 ? [] : tx.select().from(t).where(inArray(t.id, dependentIds)).orderBy(asc(t.id)).all().map(link),
    evidence: evidenceRows(tx, id).map((e) => evidenceView(e, row.evidenceRound)),
    gate: evaluateGate(tx, ctx.projectId, row),
    pendingReview: pending === undefined ? null : formatRef('approval', pending.id),
  };
}

/** What to work on: ready tasks whose dependencies are done, ordered by phase position, then id. */
export function nextWork(ctx: ProjectContext): NextResult {
  const rows = ctx.db.select().from(t).where(eq(t.projectId, ctx.projectId)).orderBy(asc(t.id)).all();
  const map = dependencyMap(ctx.db, ctx.projectId);
  const statusOf = new Map(rows.map((r) => [r.id, r.status]));
  const positions = new Map(
    ctx.db
      .select({ id: tables.phases.id, position: tables.phases.position })
      .from(tables.phases)
      .where(eq(tables.phases.projectId, ctx.projectId))
      .all()
      .map((p) => [p.id, p.position]),
  );
  const order = (r: TaskRow) => (r.phaseId === null ? Number.MAX_SAFE_INTEGER : (positions.get(r.phaseId) ?? Number.MAX_SAFE_INTEGER));
  const sorted = [...rows].sort((a, b) => order(a) - order(b) || a.id - b.id);
  const view = (r: TaskRow) => taskView(r, map.get(r.id));
  const result: NextResult = { inProgress: [], inReview: [], ready: [], waiting: [], blocked: [] };
  for (const r of sorted) {
    if (r.status === 'in_progress') result.inProgress.push(view(r));
    else if (r.status === 'in_review') result.inReview.push(view(r));
    else if (r.status === 'blocked') result.blocked.push(view(r));
    else if (r.status === 'ready') {
      const waitingFor = (map.get(r.id) ?? []).filter((d) => statusOf.get(d) !== 'done').sort((a, b) => a - b);
      if (waitingFor.length === 0) result.ready.push(view(r));
      else result.waiting.push({ task: view(r), waitingFor: waitingFor.map((d) => formatRef('task', d)) });
    }
  }
  return result;
}
