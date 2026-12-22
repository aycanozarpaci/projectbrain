import { eq, like } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction, type Connection, type Executor } from '@projectbrain/db';
import { canonicalJson } from '@projectbrain/shared';
import { isRecord, nowIso } from '../util.js';
import { versionText } from './version-text.js';

/** Where the facts of each kind keep a version. */
const FIELD: Readonly<Record<string, string>> = {
  'node.versionFile': 'version',
  'node.engine': 'node',
  'node.typescript': 'version',
  'node.packageManager': 'version',
  'php.version': 'constraint',
  'dart.sdk': 'constraint',
  'python.requires': 'constraint',
};

function cleaned(key: string, value: string, summary: string): { value: string; summary: string } | null {
  const kind = key.split('@')[0] ?? '';
  let doc: unknown;
  try {
    doc = JSON.parse(value);
  } catch {
    return null;
  }
  if (kind.endsWith('.frameworks') && Array.isArray(doc)) {
    // The summary of these facts holds names only.
    const next = canonicalJson(doc.map((f) => (isRecord(f) && typeof f.version === 'string' ? { ...f, version: versionText(f.version) } : f)));
    return next === value ? null : { value: next, summary };
  }
  const field = FIELD[kind];
  if (field === undefined || !isRecord(doc) || typeof doc[field] !== 'string') return null;
  const raw = doc[field];
  const text = versionText(raw);
  if (kind === 'node.packageManager') {
    // An older version cut the text at every "@", so the rest of an address may only be in the summary.
    const name = typeof doc.name === 'string' && /^[a-z][a-z0-9-]*$/i.test(doc.name) ? doc.name : 'unknown';
    if (name === doc.name && text === raw) return null;
    return { value: canonicalJson({ ...doc, name, version: text || null }), summary: summary.replace(/\S*@\S*/, text ? `${name}@${text}` : name) };
  }
  if (text === raw) return null;
  return { value: canonicalJson({ ...doc, [field]: text }), summary: summary.split(raw).join(text) };
}

/** Rewrites discovery facts of every status that hold an address where a version belongs. Returns how many. */
export function cleanVersions(tx: Executor, projectId: number, now: string): number {
  const me = tables.memoryEntries;
  let count = 0;
  for (const row of tx.select().from(me).where(like(me.provenance, 'discovery:%')).all()) {
    if (row.projectId !== projectId || row.factKey === null || row.value === null) continue;
    const next = cleaned(row.factKey, row.value, row.summary);
    if (next === null) continue;
    tx.update(me).set({ ...next, version: row.version + 1, updatedAt: now }).where(eq(me.id, row.id)).run();
    count += 1;
  }
  if (count > 0) appendEvent(tx, projectId, { type: 'memory.versions_cleaned', actor: 'discovery', payload: { entries: count } }, now);
  return count;
}

/** `user_version` of a database whose stored versions were checked. */
const CHECKED = 1;

/** Cleans what an older ProjectBrain stored, once per database. */
export function cleanOldDatabase(conn: Connection, projectId: number): void {
  const { sqlite } = conn;
  if ((sqlite.pragma('user_version', { simple: true }) as number) >= CHECKED) return;
  const count = writeTransaction(conn.db, (tx) => {
    const n = cleanVersions(tx, projectId, nowIso());
    sqlite.pragma(`user_version = ${CHECKED}`);
    return n;
  });
  if (count === 0) return;
  try {
    // Without this the old text stays in unused parts of the file.
    sqlite.exec('VACUUM');
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // Another process uses the database; the entries themselves are clean.
  }
}
