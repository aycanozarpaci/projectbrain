import { tables, verifyJournal, type JournalCheckpoint } from '@projectbrain/db';
import { eq } from 'drizzle-orm';
import type { JournalReport } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';

/**
 * The journal check for pages that show it on every load. The first call in a process walks the
 * whole chain; later calls walk only the events added since, from the last verified one. A
 * broken journal is walked in full every time. `projectbrain status`, `doctor`, the Health page
 * and exports always walk the whole chain.
 */
const verified = new Map<string, JournalCheckpoint>();

export function quickJournalCheck(ctx: ProjectContext): JournalReport {
  const key = `${ctx.root}|${ctx.projectId}|${ctx.uid}`;
  const from = verified.get(key);
  const report = verifyJournal(ctx.db, ctx.projectId, from);
  if (!report.ok) {
    verified.delete(key);
    return from === undefined ? report : verifyJournal(ctx.db, ctx.projectId);
  }
  const head = ctx.db
    .select({ seq: tables.projects.journalHeadSeq, hash: tables.projects.journalHeadHash })
    .from(tables.projects)
    .where(eq(tables.projects.id, ctx.projectId))
    .get();
  if (head !== undefined) verified.set(key, { seq: head.seq, hash: head.hash, events: report.events });
  return report;
}

/** Forgets every checkpoint, so the next quick check walks the whole chain (tests). */
export function forgetJournalChecks(): void {
  verified.clear();
}
