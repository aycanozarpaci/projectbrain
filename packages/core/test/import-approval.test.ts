import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyJournal } from '@projectbrain/db';
import { PbError } from '@projectbrain/shared';
import type { ProjectContext } from '../src/context.js';
import { getImport, proposeImport } from '../src/imports.js';
import { initProject } from '../src/project-service.js';
import { approvalDigest, getApproval, listEvents } from '../src/queries.js';
import { addDependencies, addTask, editTask, getTaskDetail, listTasks, moveTask, submitEvidence } from '../src/tasks.js';
import { approve, removePhase, type HumanConfirmation } from '../src/trusted/index.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'ABC234', actor: 'cli:user' };
type Status = 'backlog' | 'in_progress' | 'done';
const plan = (titles: string[], status: Status) => ({ title: `plan ${status}`, phases: [{ key: 'F1', name: 'One', state: 'planned', tasks: titles.map((title) => ({ title, status })) }] });

describe('approving a package that finishes tasks', () => {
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
  const digest = (id: number) => approvalDigest(getApproval(ctx, id));
  const versionOf = (id: number) => getTaskDetail(ctx, id).task.version;
  const codeOf = (fn: () => unknown): string | undefined => {
    try {
      fn();
    } catch (err) {
      return err instanceof PbError ? err.code : String(err);
    }
    return undefined;
  };

  describe('the acceptance criteria it counts as met', () => {
    beforeEach(() => {
      proposeImport(ctx, plan(['Ship'], 'in_progress'), 'agent:x');
      approve(ctx, 1, human, digest(1));
      editTask(ctx, 1, { acceptanceCriteria: ['Typo fixed', 'Tests pass'] }, versionOf(1), 'agent:x');
      proposeImport(ctx, plan(['Ship'], 'done'), 'agent:x');
    });

    it('are part of the preview, with those that have no evidence', () => {
      expect(getImport(ctx, 2).phases[0]!.items[0]!.criteria).toEqual([
        { text: 'Typo fixed', met: false, evidence: [] },
        { text: 'Tests pass', met: false, evidence: [] },
      ]);
      submitEvidence(ctx, 1, { kind: 'test', summary: 'ok', criteria: [2] }, 'agent:x');
      expect(getImport(ctx, 2).phases[0]!.items[0]!.criteria).toEqual([
        { text: 'Typo fixed', met: false, evidence: [] },
        { text: 'Tests pass', met: true, evidence: ['E-1 [test]: ok'] },
      ]);
    });

    it.each([
      ['other criteria', () => editTask(ctx, 1, { acceptanceCriteria: ['Penetration test passed'] }, versionOf(1), 'agent:x')],
      ['no criteria', () => editTask(ctx, 1, { acceptanceCriteria: [] }, versionOf(1), 'agent:x')],
      ['new evidence', () => submitEvidence(ctx, 1, { kind: 'test', summary: 'ok', criteria: [1] }, 'agent:x')],
    ])('are bound to the approval: %s after the preview needs a new one', (_name, change) => {
      const shown = digest(2);
      change();
      const events = listEvents(ctx).length;
      expect(codeOf(() => approve(ctx, 2, human, shown))).toBe('APPROVAL_STALE');
      expect(getTaskDetail(ctx, 1).task.status).toBe('in_progress');
      expect(listEvents(ctx)).toHaveLength(events);
      expect(approve(ctx, 2, human, digest(2)).status).toBe('approved');
      expect(getTaskDetail(ctx, 1).task.status).toBe('done');
    });

    it('stay in the applied result as they were approved', () => {
      const before = getImport(ctx, 2).phases[0]!.items[0]!.criteria;
      approve(ctx, 2, human, digest(2));
      expect(getImport(ctx, 2).phases[0]!.items[0]!.criteria).toEqual(before);
    });

    it('are left out for a task the package does not finish', () => {
      const open = Number(addTask(ctx, { title: 'open' }, 'agent:x').ref.slice(2));
      addDependencies(ctx, 1, [open], versionOf(1), 'agent:x');
      expect(getImport(ctx, 2).phases[0]!.items[0]).toMatchObject({ to: 'in_progress', criteria: [] });
    });
  });

  describe('long dependency chains', () => {
    /** t0 waits for t1, t1 for t2 and so on; the last one waits for a task that is not done. */
    const chain = (n: number) => {
      const titles = Array.from({ length: n }, (_, i) => `t${i}`);
      proposeImport(ctx, plan(titles, 'backlog'), 'agent:x');
      approve(ctx, 1, human, digest(1));
      const last = Number(addTask(ctx, { title: 'root' }, 'agent:x').ref.slice(2));
      const add = ctx.conn.sqlite.prepare("INSERT INTO task_dependencies (project_id, task_id, depends_on_id, created_by, created_at) VALUES (1, ?, ?, 'x', 'x')");
      ctx.conn.sqlite.transaction(() => {
        for (let i = 1; i <= n; i += 1) add.run(i, i === n ? last : i + 1);
      })();
      proposeImport(ctx, plan(titles, 'done'), 'agent:x');
      return last;
    };
    const timed = <T>(fn: () => T): { ms: number; value: T } => {
      const start = performance.now();
      const value = fn();
      return { ms: performance.now() - start, value };
    };

    it('are worked out once, well inside the time other writers wait', () => {
      const last = chain(300);
      const blocked = timed(() => getImport(ctx, 2));
      expect(blocked.value.phases[0]!.done).toBe(0);
      expect(blocked.value.phases[0]!.items[0]!.unmet).toEqual(['depends on T-2 (backlog): t1']);
      expect(blocked.value.phases[0]!.items[299]!.unmet).toEqual([`depends on T-${last} (backlog): root`]);
      const shown = digest(2);
      const approval = timed(() => approve(ctx, 2, human, shown));
      expect(listTasks(ctx).filter((t) => t.status === 'done')).toHaveLength(0);
      // It took 14 s and three times that before; other writers give up after 5 s.
      expect(blocked.ms).toBeLessThan(1500);
      expect(approval.ms).toBeLessThan(2500);
    });

    it('finish as a whole once nothing stands in the way', () => {
      const last = chain(300);
      editTask(ctx, last, { acceptanceCriteria: ['ok'] }, versionOf(last), 'agent:x');
      moveTask(ctx, last, 'ready', versionOf(last), 'agent:x');
      moveTask(ctx, last, 'in_progress', versionOf(last), 'agent:x');
      submitEvidence(ctx, last, { kind: 'test', summary: 'ok' }, 'agent:x');
      moveTask(ctx, last, 'done', versionOf(last), 'agent:x');
      expect(getImport(ctx, 2).phases[0]!.done).toBe(300);
      const shown = digest(2);
      expect(timed(() => approve(ctx, 2, human, shown)).ms).toBeLessThan(2500);
      expect(listTasks(ctx).every((t) => t.status === 'done')).toBe(true);
    });
  });

  it('says that a removed phase is added again, as applying does', () => {
    proposeImport(ctx, plan([], 'backlog'), 'agent:x');
    approve(ctx, 1, human, digest(1));
    removePhase(ctx, 1, human);
    proposeImport(ctx, plan([], 'backlog'), 'agent:x');
    const view = getImport(ctx, 2);
    expect(view.phases[0]!.existing).toBe(false);
    expect(view.existing.phases).toBe(0);
  });

  it('builds its statements once, not once per task, while other writers wait', () => {
    const titles = Array.from({ length: 500 }, (_, i) => `t${i}`);
    const client = (ctx.db as unknown as { $client: { prepare(sql: string): unknown } }).$client;
    for (const [id, status] of [[1, 'backlog'], [2, 'done']] as const) {
      proposeImport(ctx, plan(titles, status), 'agent:x');
      const shown = digest(id);
      const prepare = vi.spyOn(client, 'prepare');
      approve(ctx, id, human, shown);
      expect(prepare.mock.calls.length, status).toBeLessThan(100);
      prepare.mockRestore();
    }
    expect(listTasks(ctx).every((t) => t.status === 'done')).toBe(true);
    expect(verifyJournal(ctx.db, ctx.projectId).ok).toBe(true);
  });
});
