import { posix } from 'node:path';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction, type Executor } from '@projectbrain/db';
import {
  ActorSchema,
  canonicalJson,
  formatRef,
  ImportPackageInput,
  ImportView,
  msg,
  parseInput,
  parseRef,
  PbError,
  PhaseReportInput,
  type ImportPackage,
  type PhaseState,
  type ImportProposalResult,
  type TaskStatus,
} from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { deniedReason } from './discovery/secrets.js';
import { DEFAULT_DISCOVERY_OPTIONS } from './discovery/run.js';
import { requestApproval } from './proposals.js';
import { rec, recordLanguageOf, renderRecord, type RecordText } from './record-language.js';
import { decodeText, nowIso, sha256, toPosix } from './util.js';
import { blockersFrom, gateData, gateFrom } from './tasks.js';
import { approvalView, type TaskRow } from './views.js';

/**
 * Importing an existing project's plan (v1.0). An agent reads the project's own files (phase
 * documents, decision logs, question lists), builds one package and proposes it here. Nothing in
 * it is active until a person approves the package; core/trusted then writes it in one
 * transaction. ProjectBrain itself does not interpret the files: the agent does.
 */

/** Largest package file an agent may hand over. */
export const IMPORT_FILE_MAX_BYTES = 8 * 1024 * 1024;

export type ImportItemKind = 'phase' | 'task' | 'decision' | 'question';

/** What is stored for a proposed import: the validated package and the hash of each cited file. */
export interface StoredImport {
  package: ImportPackage;
  sources: Record<string, string>;
  /** What applying the package did, item by item; absent before, and in packages applied by older versions. */
  applied?: ImportView;
}

export type ImportRow = typeof tables.imports.$inferSelect;

/** Identity of a task inside an imported phase; stable while its key (or title) stays the same. */
export function importTaskKey(phaseKey: string, task: { key?: string | undefined; title: string }): string {
  return `${phaseKey}#${sha256(task.key ?? task.title).slice(0, 16)}`;
}

export interface TaskOutcome {
  status: TaskStatus;
  /** Reported done, but it cannot be yet: what is missing. */
  unmet: string[];
  /** For an existing task that finishes: its acceptance criteria, and whether each has evidence of its own. */
  criteria: Array<{ text: string; met: boolean; evidence: string[] }>;
}

/** What a package says about one task, next to the record an earlier import wrote for it. */
export interface ReportedTask {
  key: string;
  prev: TaskRow | undefined;
  phaseRequiresReview: boolean;
  reported: TaskStatus | undefined;
}

/**
 * The status every task of a package has once the package is applied, by import key. The preview
 * and core/trusted both use this, and it looks at the package as a whole before anything is
 * written, so the order of the tasks does not matter and a person approves exactly what happens.
 *
 * A task reported done keeps its status while something stands in its way: a dependency that is
 * not done after the package either, or a blocking question that is open now. A task that requires
 * review is never completed here: it goes to the review queue once its completion gate is met.
 */
export function taskOutcomes(tx: Executor, projectId: number, tasks: readonly ReportedTask[]): Map<string, TaskOutcome> {
  const outcomes = new Map<string, TaskOutcome>();
  const finishing: Array<{ key: string; prev: TaskRow }> = [];
  /** The status after the package of tasks that already exist; others keep theirs. */
  const after = new Map<number, TaskStatus>();
  for (const { key, prev, phaseRequiresReview, reported } of tasks) {
    let outcome: Omit<TaskOutcome, 'criteria'>;
    // A task someone is reviewing is left to the review.
    if (prev?.status === 'in_review') outcome = { status: 'in_review', unmet: [] };
    else if (reported === undefined) outcome = { status: prev?.status ?? 'backlog', unmet: [] };
    else if (reported !== 'done' || prev?.status === 'done') outcome = { status: reported, unmet: [] };
    else if (prev === undefined) {
      // A new task has no dependencies or questions, but no acceptance criteria to review it against either.
      outcome = phaseRequiresReview ? { status: 'in_progress', unmet: [msg('no acceptance criteria: agree on them and add them before finishing')] } : { status: 'done', unmet: [] };
    } else {
      outcome = { status: prev.requiresReview ? 'in_review' : 'done', unmet: [] };
      finishing.push({ key, prev });
    }
    outcomes.set(key, { ...outcome, criteria: [] });
    if (prev !== undefined) after.set(prev.id, outcome.status);
  }
  const data = gateData(tx, projectId, finishing.map((f) => f.prev.id));
  const blocked = (prev: TaskRow): string[] => {
    const dependencies = (data.dependencies.get(prev.id) ?? []).map((d) => ({ ...d, status: after.get(d.id) ?? d.status }));
    const questions = data.questions.get(prev.id) ?? [];
    if (!prev.requiresReview) return blockersFrom(dependencies, questions);
    // Applying records "done according to the plan" as evidence, for the person who reviews the task.
    const planEvidence = { id: 0, projectId, taskId: prev.id, round: prev.evidenceRound, kind: 'files' as const, summary: '', details: null, criteria: null, createdBy: '', createdAt: prev.updatedAt };
    return gateFrom(prev, [...(data.evidence.get(prev.id) ?? []), planEvidence], dependencies, questions).unmet;
  };
  // Starts from "all of them finish", takes back what is blocked, and then whatever waits for a task
  // taken back: each task and each dependency is looked at once, however long the chain. Tasks only
  // ever leave the finished set, so the result is the same whatever the order.
  const waiting = new Map<number, TaskRow[]>();
  for (const { prev } of finishing) {
    for (const d of data.dependencies.get(prev.id) ?? []) {
      const list = waiting.get(d.id);
      if (list === undefined) waiting.set(d.id, [prev]);
      else list.push(prev);
    }
  }
  const takenBack = new Set<number>();
  const queue = finishing.filter(({ prev }) => blocked(prev).length > 0).map((f) => f.prev);
  for (let row = queue.pop(); row !== undefined; row = queue.pop()) {
    if (takenBack.has(row.id)) continue;
    takenBack.add(row.id);
    after.set(row.id, row.status);
    for (const dependent of waiting.get(row.id) ?? []) queue.push(dependent);
  }
  // Say what is missing as it is after the package, not as it was half-way.
  for (const { key, prev } of finishing) {
    if (takenBack.has(prev.id)) outcomes.set(key, { status: prev.status, unmet: blocked(prev), criteria: [] });
    else {
      const given = data.evidence.get(prev.id) ?? [];
      const summaries = new Map(given.map((e) => [formatRef('evidence', e.id), `${formatRef('evidence', e.id)} [${e.kind}]: ${e.summary}`]));
      outcomes.get(key)!.criteria = gateFrom(prev, given, [], []).criteria.map((c) => ({ text: c.text, met: c.evidence.length > 0, evidence: c.evidence.map((ref) => summaries.get(ref) ?? ref) }));
    }
  }
  return outcomes;
}

function sourcesOf(pkg: ImportPackage): string[] {
  const paths = new Set<string>();
  for (const list of [pkg.phases, pkg.decisions, pkg.questions]) for (const item of list) if (item.source !== undefined) paths.add(item.source);
  return [...paths];
}

/** Hashes every file the package cites, through the safe reader and the secret deny list. */
function hashSources(ctx: ProjectContext, pkg: ImportPackage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of sourcesOf(pkg)) {
    const path = toPosix(raw);
    if (path === '' || path.startsWith('../') || deniedReason(path) !== null) {
      throw new PbError('SECRET_ACCESS', msg('"{path}" cannot be cited by an import: it is outside the repository or matches the secret deny list', { path: raw }));
    }
    const st = ctx.reader.stat(path);
    if (st === null || st.kind !== 'file') throw new PbError('VALIDATION', msg('source "{path}" is not a file in this repository', { path: raw }));
    if (st.size > DEFAULT_DISCOVERY_OPTIONS.maxFileBytes) {
      throw new PbError('VALIDATION', msg('source "{path}" is larger than {bytes} bytes', { path: raw, bytes: DEFAULT_DISCOVERY_OPTIONS.maxFileBytes }));
    }
    out[path] = sha256(ctx.reader.read(path));
  }
  return out;
}

/** Normalizes cited paths to the repository form, so the stored package and the hashes agree. */
function normalizeSources(pkg: ImportPackage): ImportPackage {
  const fix = <T extends { source?: string | undefined }>(x: T): T => (x.source === undefined ? x : { ...x, source: toPosix(x.source) });
  return { ...pkg, phases: pkg.phases.map(fix), decisions: pkg.decisions.map(fix), questions: pkg.questions.map(fix) };
}

type Counts = ImportView['counts'];

function countsOf(pkg: ImportPackage): Counts {
  return {
    phases: pkg.phases.length,
    tasks: pkg.phases.reduce((n, p) => n + p.tasks.length, 0),
    decisions: pkg.decisions.length,
    questions: pkg.questions.length,
  };
}

/** Keys an earlier applied import already wrote, by kind, with the record each one became. */
function knownKeys(tx: Executor, projectId: number, kind: ImportItemKind, keys: string[]): Map<string, number> {
  const found = new Map<string, number>();
  const ii = tables.importItems;
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    for (const r of tx.select({ key: ii.itemKey, id: ii.targetId }).from(ii).where(and(eq(ii.projectId, projectId), eq(ii.kind, kind), inArray(ii.itemKey, chunk))).all()) found.set(r.key, r.id);
  }
  return found;
}

interface Known {
  phases: Map<string, number>;
  tasks: Map<string, number>;
  decisions: Map<string, number>;
  questions: Map<string, number>;
}

function known(tx: Executor, projectId: number, pkg: ImportPackage): Known {
  return {
    phases: knownKeys(tx, projectId, 'phase', pkg.phases.map((p) => p.key)),
    tasks: knownKeys(tx, projectId, 'task', pkg.phases.flatMap((p) => p.tasks.map((t) => importTaskKey(p.key, t)))),
    decisions: knownKeys(tx, projectId, 'decision', pkg.decisions.map((d) => d.key)),
    questions: knownKeys(tx, projectId, 'question', pkg.questions.map((q) => q.key)),
  };
}

function existingCounts(k: Known): Counts {
  return { phases: k.phases.size, tasks: k.tasks.size, decisions: k.decisions.size, questions: k.questions.size };
}

/** Proposes a package. It creates one pending approval request; nothing else changes. */
export function proposeImport(ctx: ProjectContext, input: unknown, actorInput: string): ImportProposalResult {
  const pkg = normalizeSources(parseInput(ImportPackageInput, input));
  const actor = parseInput(ActorSchema, actorInput);
  const sources = hashSources(ctx, pkg);
  const counts = countsOf(pkg);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const existing = existingCounts(known(tx, ctx.projectId, pkg));
    const stored: StoredImport = { package: pkg, sources };
    const row = tx
      .insert(tables.imports)
      .values({ projectId: ctx.projectId, title: pkg.title, payload: canonicalJson(stored), status: 'proposed', proposedBy: actor, createdAt: now })
      .returning()
      .get();
    const ref = formatRef('import', row.id);
    appendEvent(tx, ctx.projectId, { type: 'import.proposed', actor, payload: { ref, title: row.title, counts, existing } }, now);
    const approval = requestApproval(
      tx,
      ctx.projectId,
      { type: 'import', id: row.id },
      'activate',
      renderRecord(
        recordLanguageOf(tx, ctx.projectId),
        rec('Import {ref}: {title} ({phases} phases, {tasks} tasks, {decisions} decisions, {questions} questions)', {
          ref,
          title: row.title,
          phases: counts.phases,
          tasks: counts.tasks,
          decisions: counts.decisions,
          questions: counts.questions,
        }),
      ),
      actor,
      now,
    );
    return { target: ref, approval: approvalView(approval), counts, existing };
  });
}

/**
 * Proposes the package in a JSON file inside the repository, such as one an agent wrote to
 * `.projectbrain/imports/`. The file is read through the safe reader.
 */
export function proposeImportFile(ctx: ProjectContext, pathInput: string, actorInput: string): ImportProposalResult {
  const path = toPosix(pathInput);
  if (path === '' || path.startsWith('../') || deniedReason(path) !== null) {
    throw new PbError('SECRET_ACCESS', msg('"{path}" cannot be read as an import package: it is outside the repository or matches the secret deny list', { path: pathInput }));
  }
  const st = ctx.reader.stat(path);
  if (st === null || st.kind !== 'file') throw new PbError('VALIDATION', msg('"{path}" is not a file in this repository', { path: pathInput }));
  if (st.size > IMPORT_FILE_MAX_BYTES) throw new PbError('VALIDATION', msg('"{path}" is larger than {bytes} bytes', { path: pathInput, bytes: IMPORT_FILE_MAX_BYTES }));
  return proposeImport(ctx, parsePackageText(decodeText(ctx.reader.read(path)), pathInput), actorInput);
}

/** Parses package JSON text, reporting bad JSON as a validation error. */
export function parsePackageText(text: string, label: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw new PbError('VALIDATION', msg('"{path}" is not valid JSON: {reason}', { path: label, reason: err instanceof Error ? err.message : String(err) }));
  }
}

export function getImportRow(tx: Executor, projectId: number, id: number): ImportRow {
  const row = tx.select().from(tables.imports).where(eq(tables.imports.id, id)).get();
  if (row === undefined || row.projectId !== projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('import', id) }));
  return row;
}

/** The stored package of an import row, validated again before anyone relies on it. */
export function storedImport(row: ImportRow): StoredImport {
  const raw = JSON.parse(row.payload) as { package?: unknown; sources?: unknown; applied?: unknown };
  const pkg = parseInput(ImportPackageInput, raw.package);
  const sources: Record<string, string> = {};
  if (raw.sources !== null && typeof raw.sources === 'object') {
    for (const [k, v] of Object.entries(raw.sources as Record<string, unknown>)) if (typeof v === 'string') sources[k] = v;
  }
  const applied = ImportView.safeParse(raw.applied);
  return applied.success ? { package: pkg, sources, applied: applied.data } : { package: pkg, sources };
}

/** The records earlier imports wrote for these keys, by key. */
export function currentRows<T extends { id: number }>(targets: Map<string, number>, load: (ids: number[]) => T[]): Map<string, T> {
  const ids = [...new Set(targets.values())];
  const byId = new Map<number, T>();
  for (let i = 0; i < ids.length; i += 500) for (const r of load(ids.slice(i, i + 500))) byId.set(r.id, r);
  const out = new Map<string, T>();
  for (const [key, id] of targets) {
    const r = byId.get(id);
    if (r !== undefined) out.set(key, r);
  }
  return out;
}

/** Today's status of these tasks, by ref. */
export function statusesOf(tx: Executor, projectId: number, refs: string[]): Map<string, TaskStatus> {
  const t = tables.tasks;
  const out = new Map<string, TaskStatus>();
  const ids = refs.map((ref) => parseRef(ref, 'task').id);
  for (let i = 0; i < ids.length; i += 500) {
    const rows = tx.select({ id: t.id, status: t.status }).from(t).where(and(eq(t.projectId, projectId), inArray(t.id, ids.slice(i, i + 500)))).all();
    for (const r of rows) out.set(formatRef('task', r.id), r.status);
  }
  return out;
}

/** An applied package: what applying it really did, and which of its tasks moved on since. */
function appliedView(tx: Executor, projectId: number, row: ImportRow, result: ImportView): ImportView {
  const today = statusesOf(tx, projectId, result.phases.flatMap((ph) => ph.items.flatMap((x) => (x.task === null ? [] : [x.task]))));
  return {
    ...result,
    status: row.status,
    appliedAt: row.appliedAt,
    phases: result.phases.map((ph) => ({
      ...ph,
      items: ph.items.map((x) => {
        const now = x.task === null ? undefined : today.get(x.task);
        return { ...x, now: now === undefined || now === x.to ? null : now };
      }),
    })),
  };
}

/** Everything the package would write, next to what it would replace: what a person approves. */
export function importView(tx: Executor, projectId: number, row: ImportRow): ImportView {
  const { package: pkg, sources, applied: result } = storedImport(row);
  if (row.status === 'applied' && result !== undefined) return appliedView(tx, projectId, row, result);
  const k = known(tx, projectId, pkg);
  // Applied by a version that did not keep the result: every key is known because this import wrote
  // it, so "existing" means nothing, and the tasks are shown as they are today.
  const applied = row.status === 'applied';
  const { phases: p, tasks: t, decisions: d, questions: q } = tables;
  const none = new Map<string, number>();
  const phaseRows = currentRows(applied ? none : k.phases, (ids) => tx.select().from(p).where(and(eq(p.projectId, projectId), inArray(p.id, ids))).all());
  const taskRows = currentRows(k.tasks, (ids) => tx.select().from(t).where(and(eq(t.projectId, projectId), inArray(t.id, ids))).all());
  const decisionRows = currentRows(applied ? none : k.decisions, (ids) => tx.select().from(d).where(and(eq(d.projectId, projectId), inArray(d.id, ids))).all());
  const questionRows = currentRows(applied ? none : k.questions, (ids) => tx.select().from(q).where(and(eq(q.projectId, projectId), inArray(q.id, ids))).all());
  const outcomes = taskOutcomes(
    tx,
    projectId,
    applied
      ? []
      : pkg.phases.flatMap((ph) =>
          ph.tasks.map((task) => {
            const key = importTaskKey(ph.key, task);
            return { key, prev: taskRows.get(key), phaseRequiresReview: phaseRows.get(ph.key)?.requiresReview ?? false, reported: task.status };
          }),
        ),
  );
  return {
    ref: formatRef('import', row.id),
    title: row.title,
    status: row.status,
    counts: countsOf(pkg),
    existing: applied ? { phases: 0, tasks: 0, decisions: 0, questions: 0 } : { ...existingCounts(k), phases: phaseRows.size },
    sources: Object.keys(sources).sort(),
    phases: pkg.phases.map((ph) => {
      const prev = phaseRows.get(ph.key);
      const items = ph.tasks.map((task) => {
        const key = importTaskKey(ph.key, task);
        const current = taskRows.get(key);
        const outcome = outcomes.get(key) ?? { status: current?.status ?? task.status ?? ('backlog' as const), unmet: [], criteria: [] };
        return {
          task: current === undefined ? null : formatRef('task', current.id),
          title: current?.title ?? task.title,
          description: current === undefined || applied ? (task.description ?? null) : null,
          from: applied ? null : (current?.status ?? null),
          to: outcome.status,
          now: null,
          unmet: outcome.unmet,
          criteria: outcome.criteria,
        };
      });
      return {
        key: ph.key,
        name: ph.name,
        state: ph.state,
        stateNote: ph.stateNote ?? null,
        description: ph.description ?? null,
        source: ph.source ?? null,
        tasks: items.length,
        done: items.filter((x) => x.to === 'done').length,
        // A phase a person removed is added again, although its key is known.
        existing: prev !== undefined,
        previous: prev === undefined ? null : { name: prev.name, state: prev.state, stateNote: prev.stateNote, description: prev.description },
        items,
      };
    }),
    decisions: pkg.decisions.map((dec) => {
      const current = decisionRows.get(dec.key);
      return {
        key: dec.key,
        title: current?.title ?? dec.title,
        decision: current?.decision ?? dec.decision,
        context: current === undefined ? (dec.context ?? null) : current.context,
        phase: dec.phase ?? null,
        source: dec.source ?? null,
        existing: current !== undefined,
      };
    }),
    questions: pkg.questions.map((question) => {
      const current = questionRows.get(question.key);
      const answer = current === undefined || current.status === 'open' ? (question.answer ?? null) : current.answer;
      return {
        key: question.key,
        text: current?.text ?? question.text,
        answered: answer !== null,
        answer,
        blocking: current?.blocking ?? question.blocking,
        phase: question.phase ?? null,
        source: question.source ?? null,
        existing: current !== undefined,
      };
    }),
    proposedBy: row.proposedBy,
    createdAt: row.createdAt,
    appliedAt: row.appliedAt,
  };
}

export function getImport(ctx: ProjectContext, id: number): ImportView {
  return importView(ctx.db, ctx.projectId, getImportRow(ctx.db, ctx.projectId, id));
}

export function listImports(ctx: ProjectContext): ImportView[] {
  const t = tables.imports;
  return ctx.db
    .select()
    .from(t)
    .where(eq(t.projectId, ctx.projectId))
    .orderBy(asc(t.id))
    .all()
    .map((r) => importView(ctx.db, ctx.projectId, r));
}

export interface ImportOrigin {
  key: string;
  source: string | null;
  /** Key of the imported phase the item belongs to. */
  phase: string | null;
}

/** Items an import wrote, by target id, with the key, file and phase they came from. */
export function importOrigins(ctx: ProjectContext, kind: ImportItemKind): Map<number, ImportOrigin> {
  const ii = tables.importItems;
  const out = new Map<number, ImportOrigin>();
  for (const r of ctx.db.select().from(ii).where(and(eq(ii.projectId, ctx.projectId), eq(ii.kind, kind))).all()) {
    out.set(r.targetId, { key: r.itemKey, source: r.sourcePath, phase: r.phaseKey });
  }
  return out;
}

/** Ids of the decisions and questions imported for one phase key. */
export function phaseItems(ctx: ProjectContext, phaseKey: string): { decisions: number[]; questions: number[] } {
  const ii = tables.importItems;
  const rows = ctx.db.select({ kind: ii.kind, id: ii.targetId }).from(ii).where(and(eq(ii.projectId, ctx.projectId), eq(ii.phaseKey, phaseKey))).all();
  return { decisions: rows.filter((r) => r.kind === 'decision').map((r) => r.id), questions: rows.filter((r) => r.kind === 'question').map((r) => r.id) };
}

const PHASE_STATE_RECORD: Readonly<Record<PhaseState, RecordText>> = {
  planned: rec('planned'),
  in_progress: rec('in progress'),
  waiting: rec('waiting'),
  on_hold: rec('on hold'),
  to_verify: rec('to verify'),
  done: rec('done'),
};

/**
 * An agent reports one phase: a new one, or a new state for a key an import already wrote. The
 * report becomes a one-phase package and waits for a person like any other import. Fields left
 * out keep the phase's current values; the note is kept only while the state stays the same,
 * since a note such as "waits for the customer" rarely survives a change of state.
 */
export function proposePhase(ctx: ProjectContext, input: unknown, actorInput: string): ImportProposalResult {
  const report = parseInput(PhaseReportInput, input);
  const ii = tables.importItems;
  const item = ctx.db
    .select()
    .from(ii)
    .where(and(eq(ii.projectId, ctx.projectId), eq(ii.kind, 'phase'), eq(ii.itemKey, report.key)))
    .get();
  const prev = item === undefined ? undefined : ctx.db.select().from(tables.phases).where(and(eq(tables.phases.id, item.targetId), eq(tables.phases.projectId, ctx.projectId))).get();
  const name = report.name ?? prev?.name;
  if (name === undefined) throw new PbError('VALIDATION', msg('phase "{key}" is new: give it a name', { key: report.key }));
  const stateNote = report.stateNote ?? (prev !== undefined && prev.state === report.state ? (prev.stateNote ?? undefined) : undefined);
  // A phase file that moved (for example into a "done" folder) is no longer cited from its old place.
  const oldSource = item?.sourcePath ?? undefined;
  const source = report.source ?? (oldSource !== undefined && ctx.reader.stat(oldSource)?.kind === 'file' ? oldSource : undefined);
  const language = recordLanguageOf(ctx.db, ctx.projectId);
  const title =
    prev === undefined
      ? renderRecord(language, rec('New phase {key}: {name}', { key: report.key, name }))
      : renderRecord(language, rec('Phase {key} {name}: {state}', { key: report.key, name, state: renderRecord(language, PHASE_STATE_RECORD[report.state]) }));
  return proposeImport(
    ctx,
    {
      title: title.length > 200 ? `${title.slice(0, 199)}…` : title,
      phases: [{ key: report.key, name, description: report.description ?? prev?.description ?? undefined, state: report.state, stateNote, source, tasks: report.tasks }],
    },
    actorInput,
  );
}

/** A phase file in the plan's folders that no import or phase report has brought in yet. */
export interface UntrackedPhaseFile {
  key: string;
  path: string;
}

const KEY_RE = /^([A-Za-z]+)(\d+)(?![0-9A-Za-z])/;
const keyId = (letters: string, digits: string) => `${letters.toLowerCase()}${Number.parseInt(digits, 10)}`;

/**
 * Looks for new phase files next to the imported ones. It learns the pattern from the imported
 * phases whose file name starts with their key (such as "docs/phases/F44-....md"), lists only
 * those folders, and reports Markdown files whose key (F74) no imported phase has. It reads
 * folder listings only, never file contents, and skips anything on the secret deny list.
 */
export function untrackedPhaseFiles(ctx: ProjectContext): UntrackedPhaseFile[] {
  const ii = tables.importItems;
  const rows = ctx.db.select({ key: ii.itemKey, source: ii.sourcePath }).from(ii).where(and(eq(ii.projectId, ctx.projectId), eq(ii.kind, 'phase'))).all();
  const known = new Set<string>();
  const prefixes = new Set<string>();
  const dirs = new Set<string>();
  for (const r of rows) {
    const m = KEY_RE.exec(r.key);
    if (m === null) continue;
    known.add(keyId(m[1]!, m[2]!));
    if (r.source === null) continue;
    const file = KEY_RE.exec(posix.basename(r.source));
    if (file === null || keyId(file[1]!, file[2]!) !== keyId(m[1]!, m[2]!)) continue;
    prefixes.add(m[1]!.toLowerCase());
    dirs.add(posix.dirname(r.source));
  }
  const found = new Map<string, UntrackedPhaseFile & { n: number }>();
  for (const dir of dirs) {
    let entries: ReturnType<ProjectContext['reader']['list']>;
    try {
      entries = ctx.reader.list(dir === '.' ? '' : dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.kind !== 'file' || !e.name.toLowerCase().endsWith('.md')) continue;
      const m = KEY_RE.exec(e.name);
      if (m === null || !prefixes.has(m[1]!.toLowerCase()) || known.has(keyId(m[1]!, m[2]!))) continue;
      const path = dir === '.' ? e.name : `${dir}/${e.name}`;
      if (deniedReason(path) !== null) continue;
      found.set(path, { key: `${m[1]}${m[2]}`, path, n: Number.parseInt(m[2]!, 10) });
    }
  }
  return [...found.values()].sort((a, b) => a.n - b.n || (a.path < b.path ? -1 : 1)).map(({ key, path }) => ({ key, path }));
}
