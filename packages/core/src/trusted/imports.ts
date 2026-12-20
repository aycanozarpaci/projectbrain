/**
 * Applying or turning down an import package (v1.0). Only `approve` and `reject` in this folder
 * call these, after a person confirmed on a terminal or in a signed-in dashboard session.
 */
import { and, eq, sql } from 'drizzle-orm';
import { appendEvent, tables, type Executor } from '@projectbrain/db';
import { formatRef, msg, PbError } from '@projectbrain/shared';
import { getImportRow, importTaskKey, storedImport, type ImportItemKind } from '../imports.js';
import { rec, recordLanguageOf, renderRecord } from '../record-language.js';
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
 * changed decision needs its own superseding proposal.
 */
export function applyImport(tx: Executor, projectId: number, request: ApprovalRow, actor: string, now: string): void {
  const row = getImportRow(tx, projectId, request.targetId);
  const ref = formatRef('import', row.id);
  if (row.status !== 'proposed') throw new PbError('INVALID_STATE', msg('{ref} is {status}, not proposed', { ref, status: row.status }));
  const { package: pkg, sources } = storedImport(row);
  const by = row.proposedBy;
  const language = recordLanguageOf(tx, projectId);
  const ii = tables.importItems;

  const findItem = (kind: ImportItemKind, key: string) =>
    tx.select().from(ii).where(and(eq(ii.projectId, projectId), eq(ii.kind, kind), eq(ii.itemKey, key))).get();
  const remember = (kind: ImportItemKind, key: string, targetId: number, source: string | undefined, phaseKey: string | undefined) => {
    const values = { importId: row.id, targetId, sourcePath: source ?? null, sha256AtCapture: source === undefined ? null : (sources[source] ?? null), phaseKey: phaseKey ?? null };
    const prev = findItem(kind, key);
    if (prev === undefined) tx.insert(ii).values({ projectId, kind, itemKey: key, ...values }).run();
    else tx.update(ii).set(values).where(eq(ii.id, prev.id)).run();
  };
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

  for (const ph of pkg.phases) {
    const prev = findItem('phase', ph.key);
    const prevRow = prev === undefined ? undefined : tx.select().from(p).where(and(eq(p.id, prev.targetId), eq(p.projectId, projectId))).get();
    let phaseId: number;
    if (prevRow !== undefined) {
      phaseId = prevRow.id;
      const next = { name: ph.name, description: ph.description ?? null, state: ph.state, stateNote: ph.stateNote ?? null };
      const same = prevRow.name === next.name && prevRow.description === next.description && prevRow.state === next.state && prevRow.stateNote === next.stateNote;
      if (same) result.phases.unchanged += 1;
      else {
        tx.update(p).set({ ...next, updatedAt: now, version: sql`${p.version} + 1` }).where(eq(p.id, phaseId)).run();
        appendEvent(tx, projectId, { type: 'phase.updated', actor, payload: { ref: formatRef('phase', phaseId), import: ref, fields: ['name', 'description', 'state', 'stateNote'] } }, now);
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
      appendEvent(tx, projectId, { type: 'phase.created', actor, payload: { ref: formatRef('phase', phaseId), name: ph.name, position, import: ref } }, now);
      result.phases.added += 1;
    }
    remember('phase', ph.key, phaseId, ph.source, ph.key);
    track(ph.source);

    const doneNote = renderRecord(
      language,
      ph.source === undefined ? rec('Done according to the imported plan {ref}', { ref }) : rec('Done according to {source}', { source: ph.source }),
    );
    const evidence = (taskId: number, round: number) =>
      tx.insert(tables.taskEvidence).values({ projectId, taskId, round, kind: 'files', summary: doneNote, details: null, criteria: null, createdBy: by, createdAt: now }).run();

    for (const task of ph.tasks) {
      const key = importTaskKey(ph.key, task);
      const prevItem = findItem('task', key);
      const prevTask = prevItem === undefined ? undefined : tx.select().from(t).where(and(eq(t.id, prevItem.targetId), eq(t.projectId, projectId))).get();
      if (prevTask !== undefined) {
        // A task someone is reviewing is left to the review.
        if (prevTask.status === task.status || prevTask.status === 'in_review') result.tasks.unchanged += 1;
        else {
          tx.update(t).set({ status: task.status, updatedAt: now, version: sql`${t.version} + 1` }).where(eq(t.id, prevTask.id)).run();
          if (task.status === 'done') evidence(prevTask.id, prevTask.evidenceRound);
          appendEvent(tx, projectId, { type: 'task.status_changed', actor, payload: { ref: formatRef('task', prevTask.id), from: prevTask.status, to: task.status, import: ref } }, now);
          result.tasks.updated += 1;
        }
        remember('task', key, prevTask.id, ph.source, ph.key);
        continue;
      }
      const created = tx
        .insert(t)
        .values({ projectId, title: task.title, description: task.description ?? null, status: task.status, phaseId, createdBy: by, createdAt: now, updatedAt: now })
        .returning()
        .get();
      if (task.status === 'done') evidence(created.id, 1);
      remember('task', key, created.id, ph.source, ph.key);
      result.tasks.added += 1;
    }
  }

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

  tx.update(tables.imports).set({ status: 'applied', appliedAt: now, version: sql`${tables.imports.version} + 1` }).where(eq(tables.imports.id, row.id)).run();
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
