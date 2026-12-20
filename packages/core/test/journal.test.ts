import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { tables, verifyJournal } from '@projectbrain/db';
import { initProject } from '../src/project-service.js';
import type { ProjectContext } from '../src/context.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';
import { updateVersioned } from '../src/versioning.js';
import { VersionConflictError } from '@projectbrain/shared';

describe('event journal', () => {
  let root: string;
  let ctx: ProjectContext;

  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    ctx = initProject(root).ctx;
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });

  it('is intact after normal operation', () => {
    const report = verifyJournal(ctx.db, ctx.projectId);
    expect(report.ok).toBe(true);
    expect(report.events).toBeGreaterThan(5);
  });

  it('reports an edited event at the right sequence number', () => {
    ctx.conn.sqlite.prepare("UPDATE events SET payload = '{\"forged\":true}' WHERE seq = 3").run();
    const report = verifyJournal(ctx.db, ctx.projectId);
    expect(report.ok).toBe(false);
    expect(report.breaks).toEqual([{ seq: 3, reason: expect.stringContaining('modified') }]);
  });

  it('reports a deleted event at the next sequence number', () => {
    ctx.conn.sqlite.prepare('DELETE FROM events WHERE seq = 4').run();
    const report = verifyJournal(ctx.db, ctx.projectId);
    expect(report.breaks).toEqual([{ seq: 5, reason: expect.stringContaining('previous-hash mismatch') }]);
  });

  it('reports events removed from the end', () => {
    const last = ctx.conn.sqlite.prepare('SELECT max(seq) AS s FROM events').get() as { s: number };
    ctx.conn.sqlite.prepare('DELETE FROM events WHERE seq = ?').run(last.s);
    const report = verifyJournal(ctx.db, ctx.projectId);
    expect(report.ok).toBe(false);
    expect(report.breaks[0]!.reason).toContain('removed from the end');
  });
});

describe('optimistic versioning', () => {
  let root: string;
  let ctx: ProjectContext;
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    ctx = initProject(root).ctx;
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });

  it('rejects a write based on an old version and leaves the row unchanged', () => {
    const me = tables.memoryEntries;
    const row = ctx.db.select().from(me).limit(1).get()!;
    updateVersioned(ctx.db, me, 'memory', row.id, row.version, { summary: 'first writer' });
    expect(() => updateVersioned(ctx.db, me, 'memory', row.id, row.version, { summary: 'second writer' })).toThrow(
      VersionConflictError,
    );
    const after = ctx.db.select().from(me).where(eq(me.id, row.id)).get()!;
    expect(after.summary).toBe('first writer');
    expect(after.version).toBe(row.version + 1);
  });
});
