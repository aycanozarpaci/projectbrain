import { createHash } from 'node:crypto';
import { and, asc, eq, gt } from 'drizzle-orm';
import { canonicalJson, PbError, type JournalReport, msg } from '@projectbrain/shared';
import type { Executor } from './connection.js';
import { events, GENESIS_HASH, projects } from './schema.js';

export interface NewEvent {
  type: string;
  actor: string;
  payload: Record<string, unknown>;
}

export interface EventRecord {
  seq: number;
  type: string;
  actor: string;
  payload: string;
  createdAt: string;
  prevHash: string;
  hash: string;
}

/** sha256(prevHash + "\n" + canonical event content). The format must never change. */
export function computeEventHash(
  prevHash: string,
  e: { type: string; actor: string; payload: string; createdAt: string },
): string {
  return createHash('sha256')
    .update(`${prevHash}\n${canonicalJson({ type: e.type, actor: e.actor, payload: e.payload, createdAt: e.createdAt })}`)
    .digest('hex');
}

/**
 * Appends an event and moves the journal head. Call inside the same transaction as the
 * change the event describes.
 */
export function appendEvent(tx: Executor, projectId: number, e: NewEvent, now: string): EventRecord {
  const head = tx
    .select({ seq: projects.journalHeadSeq, hash: projects.journalHeadHash })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get();
  if (head === undefined) throw new PbError('NOT_FOUND', msg('project {id} does not exist', { id: projectId }));

  const payload = canonicalJson(e.payload);
  const hash = computeEventHash(head.hash, { type: e.type, actor: e.actor, payload, createdAt: now });
  const row = tx
    .insert(events)
    .values({ projectId, type: e.type, actor: e.actor, payload, createdAt: now, prevHash: head.hash, hash })
    .returning()
    .get();
  tx.update(projects)
    .set({ journalHeadSeq: row.seq, journalHeadHash: hash })
    .where(eq(projects.id, projectId))
    .run();
  return row;
}

/** An event already verified, with the number of events up to it: where a later check resumes. */
export interface JournalCheckpoint {
  seq: number;
  hash: string;
  events: number;
}

/**
 * Walks the chain and reports every break. It detects edited, deleted or truncated events
 * made outside ProjectBrain; someone who recomputes every hash is not detected (see Threat model).
 *
 * With `from`, only the events after that checkpoint are walked (the checkpoint itself must still
 * be there with the same hash): pages use this, so their cost does not grow with the history.
 * Edits to events before the checkpoint are then found by the next full walk, not by this one.
 */
export function verifyJournal(exec: Executor, projectId: number, from?: JournalCheckpoint): JournalReport {
  const breaks: JournalReport['breaks'] = [];
  if (from !== undefined && from.seq > 0) {
    const anchor = exec.select({ hash: events.hash }).from(events).where(and(eq(events.projectId, projectId), eq(events.seq, from.seq))).get();
    if (anchor?.hash !== from.hash) {
      breaks.push({ seq: from.seq, reason: msg('previous-hash mismatch: an earlier event was changed or removed') });
    }
  }
  const rows = exec
    .select()
    .from(events)
    .where(from === undefined ? eq(events.projectId, projectId) : and(eq(events.projectId, projectId), gt(events.seq, from.seq)))
    .orderBy(asc(events.seq))
    .all();
  let prev = from?.hash ?? GENESIS_HASH;
  for (const row of rows) {
    if (row.prevHash !== prev) {
      breaks.push({ seq: row.seq, reason: msg('previous-hash mismatch: an earlier event was changed or removed') });
    }
    const expected = computeEventHash(row.prevHash, row);
    if (expected !== row.hash) {
      breaks.push({ seq: row.seq, reason: msg('content does not match its hash: this event was modified') });
    }
    prev = row.hash;
  }
  const head = exec
    .select({ seq: projects.journalHeadSeq, hash: projects.journalHeadHash })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get();
  const last = rows.at(-1) ?? (from === undefined ? undefined : { seq: from.seq, hash: from.hash });
  if (head !== undefined && (head.seq !== (last?.seq ?? 0) || head.hash !== (last?.hash ?? GENESIS_HASH))) {
    breaks.push({ seq: head.seq, reason: msg('journal head does not match the last event: events were removed from the end') });
  }
  return { ok: breaks.length === 0, events: (from?.events ?? 0) + rows.length, breaks };
}
