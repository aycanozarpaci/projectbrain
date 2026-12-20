import { and, eq } from 'drizzle-orm';
import { appendEvent, tables, type Executor } from '@projectbrain/db';
import { formatRef, isPbError, type FreshnessReport } from '@projectbrain/shared';
import type { SourceReader } from './discovery/reader.js';
import { DEFAULT_DISCOVERY_OPTIONS } from './discovery/run.js';
import { transitionMemory } from './memory-store.js';
import { sha256 } from './util.js';

export interface CurrentSource {
  exists: boolean;
  /** Content hash, a marker such as "!too_large", or null for presence-only sources. */
  sha256: string | null;
}

/** Re-reads one tracked source through the safe reader. */
export function currentSourceState(
  reader: SourceReader,
  path: string,
  tracking: 'content' | 'presence',
  maxFileBytes = DEFAULT_DISCOVERY_OPTIONS.maxFileBytes,
): CurrentSource {
  const st = reader.stat(path);
  if (st === null) return { exists: false, sha256: null };
  if (tracking === 'presence') return { exists: true, sha256: null };
  if (st.kind !== 'file') return { exists: true, sha256: `!${st.kind}` };
  if (st.size > maxFileBytes) return { exists: true, sha256: '!too_large' };
  try {
    return { exists: true, sha256: sha256(reader.read(path)) };
  } catch (err) {
    if (isPbError(err)) return { exists: true, sha256: `!${err.code.toLowerCase()}` };
    throw err;
  }
}

/**
 * On-demand freshness check (there is no file watcher). Re-hashes every tracked source and
 * marks active entries stale when a source they were captured from changed or disappeared.
 * Stale means "needs re-checking", not "false".
 */
export function checkFreshness(
  tx: Executor,
  projectId: number,
  reader: SourceReader,
  now: string,
  actor = 'freshness-check',
): FreshnessReport {
  const report: FreshnessReport = { changedSources: [], deletedSources: [], newlyStale: [] };
  const rows = tx.select().from(tables.sourceFiles).where(eq(tables.sourceFiles.projectId, projectId)).all();
  const current = new Map<number, CurrentSource>();

  for (const row of rows) {
    const cur = currentSourceState(reader, row.path, row.tracking);
    current.set(row.id, cur);
    if (!cur.exists) {
      if (row.status === 'present') {
        tx.update(tables.sourceFiles).set({ status: 'deleted', lastCheckedAt: now }).where(eq(tables.sourceFiles.id, row.id)).run();
        appendEvent(tx, projectId, { type: 'source.deleted', actor, payload: { path: row.path } }, now);
        report.deletedSources.push(row.path);
      }
      continue;
    }
    if (row.status === 'deleted' || cur.sha256 !== row.sha256) {
      tx.update(tables.sourceFiles)
        .set({ status: 'present', sha256: cur.sha256, lastCheckedAt: now })
        .where(eq(tables.sourceFiles.id, row.id))
        .run();
      if (row.tracking === 'content' || row.status === 'deleted') {
        appendEvent(tx, projectId, { type: 'source.changed', actor, payload: { path: row.path } }, now);
        report.changedSources.push(row.path);
      }
    }
  }

  const links = tx
    .select({ link: tables.memorySources, entry: tables.memoryEntries, source: tables.sourceFiles })
    .from(tables.memorySources)
    .innerJoin(tables.memoryEntries, eq(tables.memoryEntries.id, tables.memorySources.memoryId))
    .innerJoin(tables.sourceFiles, eq(tables.sourceFiles.id, tables.memorySources.sourceFileId))
    .where(and(eq(tables.memoryEntries.projectId, projectId), eq(tables.memoryEntries.lifecycleStatus, 'active')))
    .all();

  const staled = new Set<number>();
  for (const { link, entry, source } of links) {
    if (staled.has(entry.id)) continue;
    const cur = current.get(source.id);
    if (cur === undefined) continue;
    const reason = !cur.exists
      ? 'source deleted'
      : source.tracking === 'content' && cur.sha256 !== link.sha256AtCapture
        ? 'source changed'
        : null;
    if (reason === null) continue;
    transitionMemory(tx, entry, 'stale', {
      actor,
      now,
      event: 'memory.stale',
      payload: { source: source.path, reason },
    });
    staled.add(entry.id);
    report.newlyStale.push({ ref: formatRef('memory', entry.id), key: entry.factKey, summary: entry.summary, source: source.path });
  }

  tx.update(tables.projects).set({ lastCheckAt: now }).where(eq(tables.projects.id, projectId)).run();
  return report;
}
