/**
 * Applying or turning down an import package (v1.0). Only `approve` and `reject` in this folder
 * call these, after a person confirmed on a terminal or in a signed-in dashboard session.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { appendEvent, appendEvents, tables, type Executor, type NewEvent } from '@projectbrain/db';
import { canonicalJson, formatRef, msg, PbError, type ImportView, type TaskStatus } from '@projectbrain/shared';
import { currentRows, getImportRow, importTaskKey, statusesOf, storedImport, type ImportItemKind, type StoredImport } from '../imports.js';
import { rec, recordLanguageOf, renderRecord } from '../record-language.js';
import { getTaskRow, requestReview } from '../tasks.js';
import type { ApprovalRow } from '../views.js';

interface Tally {
  added: number;
  updated: number;
  unchanged: number;
}

const tally = (): Tally => ({ added: 0, updated: 0, unchanged: 0 });

/**
 * Writes the package in the caller's transaction. Items an earlier import wrote (same key) are
 * updated rather than added: a phase takes the new name, description and state, a task the new
 * status, an open question the answer the plan now records. Decisions are never rewritten: a
 * changed decision needs its own superseding proposal. A task that requires review is never
 * completed here (see taskOutcomes): approving a package is not the review of its tasks.
 * `before` is the preview the person approved, read in this transaction: its outcomes are written
 * as they are, not worked out again.
 */
export function applyImport(tx: Executor, projectId: number, request: ApprovalRow, before: ImportView, actor: string, now: string): void {
  const row = getImportRow(tx, projectId, request.targetId);
  const ref = formatRef('import', row.id);
  if (row.status !== 'proposed') throw new PbError('INVALID_STATE', msg('{ref} is {status}, not proposed', { ref, status: row.status }));
  const { package: pkg, sources } = storedImport(row);
  const by = row.proposedBy;
  const language = recordLanguageOf(tx, projectId);
  const ii = tables.importItems;

  // Read at once, and written with statements prepared once: a package can hold thousands of items,
  // and other writers wait until all are written.
  const items = new Map(tx.select({ kind: ii.kind, key: ii.itemKey, targetId: ii.targetId }).from(ii).where(eq(ii.projectId, projectId)).all().map((r) => [`${r.kind}:${r.key}`, r]));
  const findItem = (kind: ImportItemKind, key: string) => items.get(`${kind}:${key}`);
  const remember = (kind: ImportItemKind, key: string, targetId: number, source: string | undefined, phaseKey: string | undefined) => {
    remembered.push({ kind, itemKey: key, targetId, sourcePath: source ?? null, sha256AtCapture: source === undefined ? null : (sources[source] ?? null), phaseKey: phaseKey ?? null });
  };
  const remembered: Array<{ kind: ImportItemKind; itemKey: string; targetId: number; sourcePath: string | null; sha256AtCapture: string | null; phaseKey: string | null }> = [];
  const evidenceRows: Array<{ taskId: number; round: number; summary: string }> = [];
  const happened: NewEvent[] = [];
  /** Tasks that get the same new status, by that status and whether a new evidence round starts. */
  const moved = new Map<string, { status: TaskStatus; reopened: boolean; ids: number[] }>();
  const toReview: number[] = [];
  // Cited files join the freshness check, so a later edit shows the imported phase as changed.
  const tracked = new Set<string>();
  const track = (path: string | undefined) => {
    if (path === undefined || tracked.has(path)) return;
    tracked.add(path);
    const sf = tables.sourceFiles;
    const exists = tx.select({ id: sf.id }).from(sf).where(and(eq(sf.projectId, projectId), eq(sf.path, path))).get();
    if (exists === undefined) {
      tx.insert(sf)
        .values({ projectId, path, kind: 'import', tracking: 'content', sha256: sources[path] ?? null, sizeBytes: null, status: 'present', firstSeenAt: now, lastCheckedAt: now })
        .run();
    }
  };

  const result = { phases: tally(), tasks: tally(), decisions: tally(), questions: tally() };
  const p = tables.phases;
  const t = tables.tasks;
  let position = tx.select({ n: sql<number>`count(*)` }).from(p).where(eq(p.projectId, projectId)).get()!.n;

  const phaseRow = (key: string) => {
    const prev = findItem('phase', key);
    return prev === undefined ? undefined : tx.select().from(p).where(and(eq(p.id, prev.targetId), eq(p.projectId, projectId))).get();
  };
  const taskKeys = pkg.phases.flatMap((ph) => ph.tasks.map((task) => importTaskKey(ph.key, task)));
  const taskRows = currentRows(new Map(taskKeys.flatMap((key) => (findItem('task', key) === undefined ? [] : [[key, findItem('task', key)!.targetId]]))), (ids) =>
    tx.select().from(t).where(and(eq(t.projectId, projectId), inArray(t.id, ids))).all(),
  );
  const v = sql.placeholder;
  const addTask = tx
    .insert(t)
    .values({ projectId, title: v('title'), description: v('description'), status: v('status'), phaseId: v('phaseId'), requiresReview: v('requiresReview'), createdBy: by, createdAt: now, updatedAt: now })
    .returning({ id: t.id })
    .prepare();
  /** The task each item of the package became, in the package's order. */
  const written: string[][] = [];

  for (const [i, ph] of pkg.phases.entries()) {
    const refs: string[] = [];
    written.push(refs);
    const prevRow = phaseRow(ph.key);
    const requiresReview = prevRow?.requiresReview ?? false;
    let phaseId: number;
    if (prevRow !== undefined) {
      phaseId = prevRow.id;
      const next = { name: ph.name, description: ph.description ?? null, state: ph.state, stateNote: ph.stateNote ?? null };
      const same = prevRow.name === next.name && prevRow.description === next.description && prevRow.state === next.state && prevRow.stateNote === next.stateNote;
      if (same) result.phases.unchanged += 1;
      else {
        tx.update(p).set({ ...next, updatedAt: now, version: sql`${p.version} + 1` }).where(eq(p.id, phaseId)).run();
        happened.push({ type: 'phase.updated', actor, payload: { ref: formatRef('phase', phaseId), import: ref, fields: ['name', 'description', 'state', 'stateNote'] } });
        result.phases.updated += 1;
      }
    } else {
      position += 1;
      const created = tx
        .insert(p)
        .values({
          projectId,
          name: ph.name,
          description: ph.description ?? null,
          position,
          requiresReview: false,
          key: ph.key,
          state: ph.state,
          stateNote: ph.stateNote ?? null,
          createdBy: by,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      phaseId = created.id;
      happened.push({ type: 'phase.created', actor, payload: { ref: formatRef('phase', phaseId), name: ph.name, position, import: ref } });
      result.phases.added += 1;
    }
    remember('phase', ph.key, phaseId, ph.source, ph.key);
    track(ph.source);

    const doneNote = renderRecord(
      language,
      ph.source === undefined ? rec('Done according to the imported plan {ref}', { ref }) : rec('Done according to {source}', { source: ph.source }),
    );
    const evidence = (taskId: number, round: number) => evidenceRows.push({ taskId, round, summary: doneNote });

    for (const [j, task] of ph.tasks.entries()) {
      const key = importTaskKey(ph.key, task);
      const prevTask = taskRows.get(key);
      const status = before.phases[i]!.items[j]!.to;
      if (prevTask !== undefined) {
        refs.push(formatRef('task', prevTask.id));
        if (prevTask.status === status) result.tasks.unchanged += 1;
        else {
          // Reopening starts a new evidence round, as moving the task back by hand does.
          const reopened = prevTask.status === 'done';
          const group = moved.get(`${status} ${reopened}`) ?? { status, reopened, ids: [] };
          moved.set(`${status} ${reopened}`, group);
          group.ids.push(prevTask.id);
          if (status === 'done' || status === 'in_review') evidence(prevTask.id, prevTask.evidenceRound + (reopened ? 1 : 0));
          happened.push({ type: 'task.status_changed', actor, payload: { ref: formatRef('task', prevTask.id), from: prevTask.status, to: status, import: ref } });
          if (status === 'in_review') toReview.push(prevTask.id);
          result.tasks.updated += 1;
        }
        remember('task', key, prevTask.id, ph.source, ph.key);
        continue;
      }
      const created = addTask.get({ title: task.title, description: task.description ?? null, status, phaseId, requiresReview });
      refs.push(formatRef('task', created.id));
      if (status === 'done') evidence(created.id, 1);
      remember('task', key, created.id, ph.source, ph.key);
      result.tasks.added += 1;
    }
  }

  for (const { status, reopened, ids } of moved.values()) {
    const evidenceRound = reopened ? sql`${t.evidenceRound} + 1` : t.evidenceRound;
    for (let i = 0; i < ids.length; i += 500) {
      tx.update(t).set({ status, evidenceRound: sql`${evidenceRound}`, updatedAt: now, version: sql`${t.version} + 1` }).where(inArray(t.id, ids.slice(i, i + 500))).run();
    }
  }
  appendEvents(tx, projectId, happened, now);
  for (const id of toReview) requestReview(tx, getTaskRow(tx, projectId, id), by, now);

  const d = tables.decisions;
  for (const dec of pkg.decisions) {
    const prev = findItem('decision', dec.key);
    if (prev !== undefined && tx.select({ id: d.id }).from(d).where(eq(d.id, prev.targetId)).get() !== undefined) {
      result.decisions.unchanged += 1;
      continue;
    }
    const created = tx
      .insert(d)
      .values({
        projectId,
        title: dec.title,
        decision: dec.decision,
        context: dec.context ?? null,
        consequences: null,
        lifecycleStatus: 'active',
        verificationStatus: 'user_approved',
        proposedBy: by,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    remember('decision', dec.key, created.id, dec.source, dec.phase);
    track(dec.source);
    result.decisions.added += 1;
  }

  const q = tables.questions;
  const answeredBy = `import:${ref}`;
  for (const question of pkg.questions) {
    const prev = findItem('question', question.key);
    const prevRow = prev === undefined ? undefined : tx.select().from(q).where(and(eq(q.id, prev.targetId), eq(q.projectId, projectId))).get();
    if (prevRow !== undefined) {
      if (prevRow.status === 'open' && question.answer !== undefined) {
        tx.update(q).set({ status: 'answered', answer: question.answer, answeredBy, updatedAt: now, version: sql`${q.version} + 1` }).where(eq(q.id, prevRow.id)).run();
        appendEvent(tx, projectId, { type: 'question.answered', actor, payload: { ref: formatRef('question', prevRow.id), import: ref } }, now);
        result.questions.updated += 1;
      } else result.questions.unchanged += 1;
      remember('question', question.key, prevRow.id, question.source, question.phase);
      continue;
    }
    const answered = question.answer !== undefined;
    const created = tx
      .insert(q)
      .values({
        projectId,
        text: question.text,
        status: answered ? 'answered' : 'open',
        blocking: question.blocking,
        answer: question.answer ?? null,
        createdBy: by,
        answeredBy: answered ? answeredBy : null,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    remember('question', question.key, created.id, question.source, question.phase);
    track(question.source);
    result.questions.added += 1;
  }

  const addEvidence = tx
    .insert(tables.taskEvidence)
    .values({ projectId, taskId: v('taskId'), round: v('round'), kind: 'files', summary: v('summary'), details: null, criteria: null, createdBy: by, createdAt: now })
    .prepare();
  for (const x of evidenceRows) addEvidence.run(x);
  const addItem = tx
    .insert(ii)
    .values({ projectId, importId: row.id, kind: v('kind'), itemKey: v('itemKey'), targetId: v('targetId'), sourcePath: v('sourcePath'), sha256AtCapture: v('sha256AtCapture'), phaseKey: v('phaseKey') })
    .onConflictDoUpdate({
      target: [ii.projectId, ii.kind, ii.itemKey],
      set: { importId: sql`excluded.import_id`, targetId: sql`excluded.target_id`, sourcePath: sql`excluded.source_path`, sha256AtCapture: sql`excluded.sha256_at_capture`, phaseKey: sql`excluded.phase_key` },
    })
    .prepare();
  for (const x of remembered) addItem.run(x);

  // Keep what happened, with each task as it stands in the database now, not as the package reported it.
  const statuses = statusesOf(tx, projectId, written.flat());
  const applied = {
    ...before,
    phases: before.phases.map((ph, i) => ({
      ...ph,
      items: ph.items.map((x, j) => {
        const task = written[i]![j]!;
        return { ...x, task, to: statuses.get(task)! };
      }),
    })),
  };
  const stored: StoredImport = { package: pkg, sources, applied };
  tx.update(tables.imports).set({ status: 'applied', payload: canonicalJson(stored), appliedAt: now, version: sql`${tables.imports.version} + 1` }).where(eq(tables.imports.id, row.id)).run();
  appendEvent(tx, projectId, { type: 'import.applied', actor, payload: { ref, title: row.title, approval: formatRef('approval', request.id), result } }, now);
}

/** Turning a package down writes nothing but its status. */
export function rejectImport(tx: Executor, projectId: number, request: ApprovalRow, reason: string, actor: string, now: string): void {
  const row = getImportRow(tx, projectId, request.targetId);
  const ref = formatRef('import', row.id);
  if (row.status !== 'proposed') throw new PbError('INVALID_STATE', msg('{ref} is {status}, not proposed', { ref, status: row.status }));
  tx.update(tables.imports).set({ status: 'rejected', version: sql`${tables.imports.version} + 1` }).where(eq(tables.imports.id, row.id)).run();
  appendEvent(tx, projectId, { type: 'import.rejected', actor, payload: { ref, approval: formatRef('approval', request.id), reason } }, now);
}
