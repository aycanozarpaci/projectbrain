import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyJournal } from '@projectbrain/db';
import { BOARD_MAX, taskBoard, taskCreators } from '../src/board.js';
import type { ProjectContext } from '../src/context.js';
import { runDoctor } from '../src/doctor.js';
import { forgetJournalChecks, quickJournalCheck } from '../src/journal-check.js';
import { initProject } from '../src/project-service.js';
import { addTask, moveTask, submitEvidence } from '../src/tasks.js';
import { addPhase, type HumanConfirmation } from '../src/trusted/index.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };

describe('task board', () => {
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

  /** n ready tasks, oldest first, with distinct update times. */
  function seed(n: number, title = (i: number) => `Task ${i}`) {
    const ids: number[] = [];
    for (let i = 1; i <= n; i++) {
      const id = Number(addTask(ctx, { title: title(i), status: 'ready', acceptanceCriteria: ['a', 'b'] }, 'agent:codex').ref.slice(2));
      ctx.conn.sqlite.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), id);
      ids.push(id);
    }
    return ids;
  }
  const column = (b: ReturnType<typeof taskBoard>, status: string) => b.columns.find((c) => c.status === status)!;

  it('shows the 10 most recently updated cards per column with the real count, and more on request', () => {
    seed(35);
    const board = taskBoard(ctx);
    const ready = column(board, 'ready');
    expect(ready.total).toBe(35);
    expect(ready.cards.map((c) => c.task.title)).toEqual(Array.from({ length: 10 }, (_v, i) => `Task ${35 - i}`));
    expect(board.all).toBe(35);
    expect(column(taskBoard(ctx, { limits: { ready: 20 } }), 'ready').cards).toHaveLength(20);
    expect(column(taskBoard(ctx, { limits: { ready: 10_000 } }), 'ready').cards).toHaveLength(Math.min(35, BOARD_MAX));
    expect(column(board, 'done')).toMatchObject({ total: 0, cards: [] });
  });

  it('filters by text, reference, phase, creator and review, and counts what matches', () => {
    const ids = seed(12, (i) => (i % 3 === 0 ? `Fix login ${i}` : `Write docs ${i}`));
    const phase = addPhase(ctx, { name: 'Auth' }, human);
    ctx.conn.sqlite.prepare('UPDATE tasks SET phase_id = ? WHERE id IN (?, ?)').run(Number(phase.ref.slice(2)), ids[0], ids[1]);
    addTask(ctx, { title: '100% literal_match', requiresReview: true }, 'cli:user');

    const login = taskBoard(ctx, { filter: { text: 'login' } });
    expect(login.matching).toBe(4);
    expect(login.all).toBe(13);
    expect(taskBoard(ctx, { filter: { text: `T-${ids[4]}` } }).matching).toBe(1);
    // LIKE wildcards in the text match only themselves.
    expect(taskBoard(ctx, { filter: { text: '%' } }).matching).toBe(1);
    expect(taskBoard(ctx, { filter: { text: 'l_teral' } }).matching).toBe(0);
    expect(taskBoard(ctx, { filter: { phaseId: Number(phase.ref.slice(2)) } }).matching).toBe(2);
    expect(taskBoard(ctx, { filter: { createdBy: 'cli:user' } }).matching).toBe(1);
    expect(taskBoard(ctx, { filter: { review: true } }).matching).toBe(1);
    expect(taskCreators(ctx)).toEqual(['agent:codex', 'cli:user']);
  });

  it('counts met criteria from the current round without a task detail per card', () => {
    const [id] = seed(1);
    moveTask(ctx, id!, 'in_progress', 1, 'agent:codex');
    submitEvidence(ctx, id!, { kind: 'test', summary: 'first passes', criteria: [1] }, 'agent:codex');
    expect(column(taskBoard(ctx), 'in_progress').cards[0]).toMatchObject({ met: 1, total: 2 });
    submitEvidence(ctx, id!, { kind: 'test', summary: 'all pass' }, 'agent:codex');
    expect(column(taskBoard(ctx), 'in_progress').cards[0]).toMatchObject({ met: 2, total: 2 });
  });

  it('keeps the doctor task check the same when it reads in bulk', () => {
    const [id] = seed(1);
    ctx.conn.sqlite.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(id);
    const check = runDoctor(ctx, { checkSources: false }).checks.find((c) => c.name === 'task state')!;
    expect(check.level).toBe('warn');
    expect(check.items.join('\n')).toContain('no evidence for criterion 1: a');
  });
});

describe('quick journal check for pages', () => {
  let root: string;
  let ctx: ProjectContext;
  beforeEach(() => {
    forgetJournalChecks();
    root = tempDir();
    makeTsApp(root);
    ctx = initProject(root).ctx;
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });

  const sqlite = () => ctx.conn.sqlite;
  const lastSeq = () => (sqlite().prepare('SELECT max(seq) AS s FROM events').get() as { s: number }).s;
  const forge = (seq: number) => sqlite().prepare(`UPDATE events SET payload = '{"forged":true}' WHERE seq = ?`).run(seq);

  it('follows new events and matches the full walk', () => {
    expect(quickJournalCheck(ctx).ok).toBe(true);
    addTask(ctx, { title: 'one more' }, 'agent:codex');
    expect(quickJournalCheck(ctx)).toEqual(verifyJournal(ctx.db, ctx.projectId));
  });

  it('finds an edit after the last check; one before it waits for the full walk', () => {
    quickJournalCheck(ctx);
    forge(2);
    expect(quickJournalCheck(ctx).ok).toBe(true);
    expect(verifyJournal(ctx.db, ctx.projectId).ok).toBe(false);

    const before = lastSeq();
    addTask(ctx, { title: 'and another' }, 'agent:codex');
    forge(before + 1);
    const report = quickJournalCheck(ctx);
    expect(report.ok).toBe(false);
    // A broken journal is walked in full every time.
    expect(quickJournalCheck(ctx)).toEqual(verifyJournal(ctx.db, ctx.projectId));
  });

  it('notices when the checkpoint itself is removed', () => {
    quickJournalCheck(ctx);
    sqlite().prepare('DELETE FROM events WHERE seq = ?').run(lastSeq());
    expect(quickJournalCheck(ctx).ok).toBe(false);
  });
});
