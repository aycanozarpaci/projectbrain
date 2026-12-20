import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { tables, verifyJournal, writeTransaction } from '@projectbrain/db';
import { formatRef, msg, type DoctorCheck, type DoctorResult } from '@projectbrain/shared';
import { PB_DIR, type ProjectContext } from './context.js';
import { checkFreshness } from './freshness.js';
import { quickJournalCheck } from './journal-check.js';
import { dependencyMap, findPath, gateFrom } from './tasks.js';
import { nowIso } from './util.js';
import type { EvidenceRow, TaskRow } from './views.js';

const STALE_APPROVAL_DAYS = 7;

const ok = (name: string, message: string): DoctorCheck => ({ name, level: 'ok', message, items: [] });
const finding = (name: string, level: 'warn' | 'error', message: string, items: string[]): DoctorCheck => ({ name, level, message, items });

/**
 * `projectbrain doctor`: read-only consistency checks (apart from the freshness re-check, which
 * marks entries stale like `status` does). Errors point at damage or edits made outside
 * ProjectBrain; warnings at things a person should look at.
 */
export function runDoctor(ctx: ProjectContext, opts: { checkSources?: boolean; quickJournal?: boolean } = {}): DoctorResult {
  const checks: DoctorCheck[] = [];
  const sqlite = ctx.conn.sqlite;
  const p = ctx.projectId;
  const db = ctx.db;

  // 1. SQLite itself.
  const integrity = (sqlite.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>).map((r) => r.integrity_check);
  checks.push(integrity.length === 1 && integrity[0] === 'ok' ? ok(msg('database integrity'), msg('SQLite integrity check passed')) : finding(msg('database integrity'), 'error', msg('SQLite reports damage'), integrity));
  const fk = sqlite.prepare('PRAGMA foreign_key_check').all() as Array<{ table: string; rowid: number; parent: string }>;
  checks.push(
    fk.length === 0
      ? ok(msg('foreign keys'), msg('every reference points at an existing row'))
      : finding(msg('foreign keys'), 'error', msg('{n} row(s) reference missing rows', { n: fk.length }), fk.map((r) => msg('{table} row {rowid} -> {parent}', { table: r.table, rowid: r.rowid, parent: r.parent }))),
  );

  // 2. Event journal.
  // The overview's health badge resumes the journal check; the Health page and the CLI walk it all.
  const journal = opts.quickJournal ? quickJournalCheck(ctx) : verifyJournal(db, p);
  checks.push(
    journal.ok
      ? ok(msg('event journal'), msg('{n} events, hash chain intact', { n: journal.events }))
      : finding(
          msg('event journal'),
          'error',
          msg('the hash chain is broken in {n} place(s): events were changed, deleted or inserted outside ProjectBrain', { n: journal.breaks.length }),
          journal.breaks.map((b) => msg('event {seq}: {reason}', { seq: b.seq, reason: b.reason })),
        ),
  );

  // 3. Freshness.
  // The dashboard passes checkSources: false so that looking never changes anything.
  if (opts.checkSources !== false) writeTransaction(db, (tx) => checkFreshness(tx, p, ctx.reader, nowIso(), 'doctor'));
  const stale = db
    .select({ id: tables.memoryEntries.id, summary: tables.memoryEntries.summary })
    .from(tables.memoryEntries)
    .where(and(eq(tables.memoryEntries.projectId, p), eq(tables.memoryEntries.lifecycleStatus, 'stale')))
    .orderBy(asc(tables.memoryEntries.id))
    .all();
  checks.push(
    stale.length === 0
      ? ok(msg('memory freshness'), msg('no stale memory entries'))
      : finding(
          msg('memory freshness'),
          'warn',
          stale.length === 1
            ? msg('1 memory entry is stale: the source changed; re-check it')
            : msg('{n} memory entries are stale: the source changed; re-check them', { n: stale.length }),
          stale.map((m) => `${formatRef('memory', m.id)} ${m.summary}`),
        ),
  );

  // 4. Approvals: every human-approved thing must have an approved request, and the reverse.
  const approvals = db.select().from(tables.approvalRequests).where(eq(tables.approvalRequests.projectId, p)).all();
  const approvedTargets = new Set(approvals.filter((a) => a.status === 'approved').map((a) => `${a.targetType}:${a.targetId}`));
  // Decisions an approved import wrote were approved with the package (v1.0).
  for (const item of db.select().from(tables.importItems).where(eq(tables.importItems.projectId, p)).all()) {
    if (approvedTargets.has(`import:${item.importId}`)) approvedTargets.add(`${item.kind}:${item.targetId}`);
  }
  const forged: string[] = [];
  const lifecycleTables = [
    ['decision', tables.decisions],
    ['rule', tables.rules],
    ['memory', tables.memoryEntries],
  ] as const;
  for (const [entity, table] of lifecycleTables) {
    for (const r of db.select({ id: table.id, s: table.lifecycleStatus, v: table.verificationStatus }).from(table).where(eq(table.projectId, p)).all()) {
      const humanOnly = entity !== 'memory' && ['active', 'stale', 'superseded'].includes(r.s);
      if ((r.v === 'user_approved' || humanOnly) && !approvedTargets.has(`${entity}:${r.id}`)) {
        forged.push(msg('{ref} is {state} but no approved request exists', { ref: formatRef(entity, r.id), state: `${r.s}/${r.v}` }));
      }
    }
  }
  const t = tables.tasks;
  for (const task of db.select().from(t).where(and(eq(t.projectId, p), eq(t.status, 'done'), eq(t.requiresReview, true))).all()) {
    if (!approvedTargets.has(`task:${task.id}`)) forged.push(msg('{ref} requires review and is done, but no review was approved', { ref: formatRef('task', task.id) }));
  }
  checks.push(
    forged.length === 0
      ? ok(msg('approvals'), msg("everything that needs a person's approval has one"))
      : finding(msg('approvals'), 'error', msg('some items look approved without an approval: likely edited outside ProjectBrain'), forged),
  );

  const missingTargets: string[] = [];
  for (const a of approvals) {
    const table = { decision: tables.decisions, rule: tables.rules, memory: tables.memoryEntries, task: tables.tasks, import: tables.imports }[a.targetType];
    const row = db.select({ id: table.id }).from(table).where(eq(table.id, a.targetId)).get();
    if (row === undefined) missingTargets.push(`${formatRef('approval', a.id)} -> ${formatRef(a.targetType, a.targetId)}`);
  }
  if (missingTargets.length > 0) checks.push(finding(msg('approval targets'), 'error', msg('approval requests point at missing items'), missingTargets));

  const cutoff = Date.now() - STALE_APPROVAL_DAYS * 86_400_000;
  const old = approvals.filter((a) => a.status === 'pending' && Date.parse(a.createdAt) < cutoff);
  const pending = approvals.filter((a) => a.status === 'pending').length;
  checks.push(
    old.length > 0
      ? finding(
          msg('pending approvals'),
          'warn',
          msg('{n} request(s) have waited more than {days} days', { n: old.length, days: STALE_APPROVAL_DAYS }),
          old.map((a) => `${formatRef('approval', a.id)} ${a.summary}`),
        )
      : ok(msg('pending approvals'), pending === 0 ? msg('nothing waits for approval') : msg('{n} request(s) wait for approval', { n: pending })),
  );

  // 5. Tasks.
  const map = dependencyMap(db, p);
  const cycles: string[] = [];
  for (const [taskId, targets] of map) {
    for (const target of targets) {
      const path = findPath(map, target, taskId);
      if (path !== null) cycles.push([taskId, ...path].map((id) => formatRef('task', id)).join(' -> '));
    }
  }
  checks.push(
    cycles.length === 0
      ? ok(msg('task dependencies'), msg('no dependency cycles'))
      : finding(msg('task dependencies'), 'error', msg('dependency cycles exist (they cannot be created through ProjectBrain)'), [...new Set(cycles)]),
  );

  const rows = db.select().from(t).where(eq(t.projectId, p)).orderBy(asc(t.id)).all();
  const statusOf = new Map(rows.map((r) => [r.id, r.status]));
  // Read evidence, tasks and blocking questions once, so the check costs the same per task
  // with 10 tasks or 10,000.
  const byId = new Map(rows.map((r) => [r.id, r]));
  const evidenceOf = new Map<number, EvidenceRow[]>();
  for (const e of db.select().from(tables.taskEvidence).where(eq(tables.taskEvidence.projectId, p)).orderBy(asc(tables.taskEvidence.id)).all()) {
    const list = evidenceOf.get(e.taskId);
    if (list === undefined) evidenceOf.set(e.taskId, [e]);
    else list.push(e);
  }
  const questionsOf = new Map<number, Array<{ id: number; text: string }>>();
  const q = tables.questions;
  for (const open of db.select().from(q).where(and(eq(q.projectId, p), eq(q.status, 'open'), eq(q.blocking, true))).orderBy(asc(q.id)).all()) {
    if (open.taskId === null) continue;
    questionsOf.set(open.taskId, [...(questionsOf.get(open.taskId) ?? []), open]);
  }
  const taskIssues: string[] = [];
  for (const r of rows) {
    const ref = formatRef('task', r.id);
    if (r.status === 'done') {
      const deps = (map.get(r.id) ?? []).slice().sort((a, b) => a - b).map((id) => byId.get(id)).filter((d): d is TaskRow => d !== undefined);
      const gate = gateFrom(r, evidenceOf.get(r.id) ?? [], deps, questionsOf.get(r.id) ?? []);
      if (!gate.passed) taskIssues.push(msg('{ref} is done but would not pass the gate today: {unmet}', { ref, unmet: gate.unmet.join('; ') }));
    }
    if (r.status === 'in_progress' || r.status === 'in_review') {
      const open = (map.get(r.id) ?? []).filter((d) => statusOf.get(d) !== 'done');
      if (open.length > 0) taskIssues.push(msg('{ref} is {status} while {list} is not done', { ref, status: r.status, list: open.map((d) => formatRef('task', d)).join(', ') }));
    }
  }
  checks.push(
    taskIssues.length === 0
      ? ok(msg('task state'), msg('{n} task(s) consistent with their gates', { n: rows.length }))
      : finding(msg('task state'), 'warn', msg('some tasks no longer match their gates (for example a dependency was reopened)'), taskIssues),
  );
  // Every task in review must have a pending request, or nobody is asked to look at it.
  const reviewTasks = rows.filter((r) => r.status === 'in_review').map((r) => r.id);
  if (reviewTasks.length > 0) {
    const withRequest = new Set(
      db
        .select({ id: tables.approvalRequests.targetId })
        .from(tables.approvalRequests)
        .where(and(eq(tables.approvalRequests.targetType, 'task'), eq(tables.approvalRequests.status, 'pending'), inArray(tables.approvalRequests.targetId, reviewTasks)))
        .all()
        .map((a) => a.id),
    );
    const orphaned = reviewTasks.filter((id) => !withRequest.has(id)).map((id) => msg('{ref} is in review without a pending review request', { ref: formatRef('task', id) }));
    if (orphaned.length > 0) {
      checks.push(finding(msg('task reviews'), 'warn', msg('tasks wait in review but nobody was asked; "projectbrain review" asks you to review them'), orphaned));
    }
  }

  // 6. Files.
  checks.push(
    existsSync(join(ctx.root, PB_DIR, '.gitignore'))
      ? ok(msg('gitignore'), msg('.projectbrain/.gitignore keeps the database out of Git'))
      : finding(msg('gitignore'), 'warn', msg('.projectbrain/.gitignore is missing; run "projectbrain init" to restore it so the database is not committed'), []),
  );

  const errors = checks.filter((c) => c.level === 'error').length;
  const warnings = checks.filter((c) => c.level === 'warn').length;
  return { ok: errors === 0, errors, warnings, checks };
}
