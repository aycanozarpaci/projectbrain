import { and, eq, inArray } from 'drizzle-orm';
import { appendEvent, tables, type Executor } from '@projectbrain/db';
import { formatRef, isPbError, type FreshnessReport } from '@projectbrain/shared';
import { isUnreadable, type SourceReader } from './discovery/reader.js';
import { DEFAULT_DISCOVERY_OPTIONS } from './discovery/run.js';
import { transitionMemory } from './memory-store.js';
import { sha256 } from './util.js';

/** Kept as the hash of a source that discovery read again without finding the fact in it. */
export const NOT_DETECTED = '!not_detected';

export interface CurrentSource {
  exists: boolean;
  /** Null when the size is not known. */
  size: number | null;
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
  let size: number | null = null;
  try {
    const st = reader.stat(path);
    if (st === null) return { exists: false, size, sha256: null };
    size = st.size;
    if (tracking === 'presence') return { exists: true, size, sha256: null };
    if (st.kind !== 'file') return { exists: true, size, sha256: `!${st.kind}` };
    if (st.size > maxFileBytes) return { exists: true, size, sha256: '!too_large' };
    return { exists: true, size, sha256: sha256(reader.read(path)) };
  } catch (err) {
    if (isPbError(err)) return { exists: true, size, sha256: `!${err.code.toLowerCase()}` };
    // It cannot be checked now, so what rests on it needs a look; it comes back once it can be read.
    if (isUnreadable(err)) return { exists: true, size, sha256: tracking === 'presence' ? null : '!unreadable' };
    throw err;
  }
}

/**
 * On-demand freshness check (there is no file watcher). Re-hashes every tracked source and
 * marks active entries stale when a source they were captured from changed or disappeared.
 * Stale means "needs re-checking", not "false": when every source of a stale entry has the content
 * it was captured from again, the entry is active again.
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
        .set({ status: 'present', sha256: cur.sha256, ...(cur.size === null ? {} : { sizeBytes: cur.size }), lastCheckedAt: now })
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
    .where(and(eq(tables.memoryEntries.projectId, projectId), inArray(tables.memoryEntries.lifecycleStatus, ['active', 'stale'])))
    .all();

  const checked = new Map<number, { entry: (typeof links)[number]['entry']; source: string; reason: string | null }>();
  for (const { link, entry, source } of links) {
    if (checked.get(entry.id)?.reason) continue;
    const cur = current.get(source.id);
    if (cur === undefined) continue;
    const same = source.tracking === 'content' ? cur.sha256 === link.sha256AtCapture : link.sha256AtCapture !== NOT_DETECTED;
    checked.set(entry.id, { entry, source: source.path, reason: !cur.exists ? 'source deleted' : same ? null : 'source changed' });
  }
  for (const { entry, source, reason } of checked.values()) {
    if (reason === null) {
      if (entry.lifecycleStatus === 'stale') transitionMemory(tx, entry, 'active', { actor, now, event: 'memory.refreshed', payload: { source, reason: 'source is as it was' } });
      continue;
    }
    if (entry.lifecycleStatus === 'stale') continue;
    transitionMemory(tx, entry, 'stale', {
      actor,
      now,
      event: 'memory.stale',
      payload: { source, reason },
    });
    report.newlyStale.push({ ref: formatRef('memory', entry.id), key: entry.factKey, summary: entry.summary, source });
  }

  tx.update(tables.projects).set({ lastCheckAt: now }).where(eq(tables.projects.id, projectId)).run();
  return report;
}
