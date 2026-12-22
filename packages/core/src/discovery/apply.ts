import { and, eq, inArray, like, notLike } from 'drizzle-orm';
import { appendEvent, tables, type Executor } from '@projectbrain/db';
import { canonicalJson, formatRef } from '@projectbrain/shared';
import { transitionMemory } from '../memory-store.js';
import { updateVersioned } from '../versioning.js';
import { renderRecord } from '../record-language.js';
import { NOT_DETECTED } from '../freshness.js';
import type { DiscoveryResult } from './run.js';
import { cleanVersions } from './stored-versions.js';

export interface ApplyCounts {
  captured: number;
  refreshed: number;
  unchanged: number;
  superseded: number;
  stale: number;
}

const ACTOR = 'discovery';

/**
 * Reconciles a discovery result with the database so that re-running `init` is idempotent:
 * same key and value -> refreshed or unchanged; same key, new value -> old entry superseded
 * and a new one captured; key no longer produced -> stale. Summaries are written in the record
 * language, so changing it and running `init` again rewrites them in place.
 */
export function applyDiscovery(tx: Executor, projectId: number, result: DiscoveryResult, now: string, language: string | null = null): ApplyCounts {
  const facts = result.facts.map((f) => (f.text === undefined ? f : { ...f, summary: renderRecord(language, f.text) }));
  const counts: ApplyCounts = { captured: 0, refreshed: 0, unchanged: 0, superseded: 0, stale: 0 };
  const sf = tables.sourceFiles;
  const me = tables.memoryEntries;
  const ms = tables.memorySources;

  cleanVersions(tx, projectId, now);

  // 1. Upsert the sources discovery read.
  const sourceIds = new Map<string, { id: number; sha256: string | null }>();
  for (const s of result.sources) {
    const existing = tx.select().from(sf).where(and(eq(sf.projectId, projectId), eq(sf.path, s.path))).get();
    if (existing === undefined) {
      const row = tx
        .insert(sf)
        .values({
          projectId,
          path: s.path,
          kind: s.detector,
          tracking: s.tracking,
          sha256: s.sha256,
          sizeBytes: s.sizeBytes,
          status: 'present',
          firstSeenAt: now,
          lastCheckedAt: now,
        })
        .returning({ id: sf.id })
        .get();
      sourceIds.set(s.path, { id: row.id, sha256: s.sha256 });
    } else {
      tx.update(sf)
        .set({ kind: s.detector, tracking: s.tracking, sha256: s.sha256, sizeBytes: s.sizeBytes, status: 'present', lastCheckedAt: now })
        .where(eq(sf.id, existing.id))
        .run();
      sourceIds.set(s.path, { id: existing.id, sha256: s.sha256 });
    }
  }

  // 2. Live discovery entries by key.
  const live = new Map(
    tx
      .select()
      .from(me)
      .where(and(eq(me.projectId, projectId), like(me.provenance, 'discovery:%'), inArray(me.lifecycleStatus, ['active', 'stale'])))
      .all()
      .filter((r) => r.factKey !== null)
      .map((r) => [r.factKey as string, r]),
  );

  // An older version let agents use keys that belong to discovery. Such an entry keeps its text and
  // its status; only the key goes back, so that both can be kept.
  const taken = new Map(
    tx
      .select()
      .from(me)
      .where(and(eq(me.projectId, projectId), notLike(me.provenance, 'discovery:%'), inArray(me.lifecycleStatus, ['proposed', 'active', 'stale'])))
      .all()
      .filter((r) => r.factKey !== null)
      .map((r) => [r.factKey as string, r]),
  );

  const insertFact = (f: DiscoveryResult['facts'][number]): number => {
    const row = tx
      .insert(me)
      .values({
        projectId,
        kind: f.kind,
        factKey: f.key,
        summary: f.summary,
        value: canonicalJson(f.value),
        lifecycleStatus: 'active',
        verificationStatus: 'source_verified',
        provenance: f.provenance,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: me.id })
      .get();
    const src = sourceIds.get(f.source);
    if (src !== undefined) tx.insert(ms).values({ memoryId: row.id, sourceFileId: src.id, sha256AtCapture: src.sha256 }).run();
    return row.id;
  };

  const relink = (memoryId: number, sourcePath: string): void => {
    const src = sourceIds.get(sourcePath);
    tx.delete(ms).where(eq(ms.memoryId, memoryId)).run();
    if (src !== undefined) tx.insert(ms).values({ memoryId, sourceFileId: src.id, sha256AtCapture: src.sha256 }).run();
  };

  // 3. Reconcile each fact.
  for (const f of facts) {
    const other = taken.get(f.key);
    if (other !== undefined) {
      updateVersioned(tx, me, 'memory', other.id, other.version, { factKey: null, updatedAt: now });
      appendEvent(tx, projectId, { type: 'memory.key_released', actor: ACTOR, payload: { ref: formatRef('memory', other.id), key: f.key } }, now);
    }
    const existing = live.get(f.key);
    live.delete(f.key);
    const value = canonicalJson(f.value);

    if (existing === undefined) {
      const id = insertFact(f);
      appendEvent(tx, projectId, { type: 'memory.captured', actor: ACTOR, payload: { ref: formatRef('memory', id), key: f.key } }, now);
      counts.captured += 1;
      continue;
    }

    if (existing.value === value) {
      relink(existing.id, f.source);
      if (existing.lifecycleStatus === 'stale') {
        transitionMemory(tx, existing, 'active', {
          actor: ACTOR,
          now,
          event: 'memory.refreshed',
          verification: 'source_verified',
          extra: { summary: f.summary, provenance: f.provenance },
        });
        counts.refreshed += 1;
      } else {
        if (existing.summary !== f.summary || existing.provenance !== f.provenance) {
          updateVersioned(tx, me, 'memory', existing.id, existing.version, {
            summary: f.summary,
            provenance: f.provenance,
            updatedAt: now,
          });
        }
        counts.unchanged += 1;
      }
      continue;
    }

    // Value changed: supersede the old entry, then capture the new one.
    transitionMemory(tx, existing, 'superseded', { actor: ACTOR, now, event: 'memory.superseded' });
    const newId = insertFact(f);
    tx.update(me).set({ supersededById: newId }).where(eq(me.id, existing.id)).run();
    appendEvent(
      tx,
      projectId,
      { type: 'memory.captured', actor: ACTOR, payload: { ref: formatRef('memory', newId), key: f.key, supersedes: formatRef('memory', existing.id) } },
      now,
    );
    counts.superseded += 1;
  }

  // 4. Facts that are no longer produced become stale (not deleted, not "false").
  for (const entry of live.values()) {
    // The same source without the fact: the freshness check must not take it for unchanged.
    tx.update(ms).set({ sha256AtCapture: NOT_DETECTED }).where(eq(ms.memoryId, entry.id)).run();
    if (entry.lifecycleStatus !== 'active') continue;
    transitionMemory(tx, entry, 'stale', {
      actor: ACTOR,
      now,
      event: 'memory.stale',
      payload: { reason: 'no longer detected' },
    });
    counts.stale += 1;
  }

  return counts;
}
