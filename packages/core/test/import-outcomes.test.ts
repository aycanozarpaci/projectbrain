import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectContext } from '../src/context.js';
import { getImport, proposeImport, proposePhase } from '../src/imports.js';
import { initProject } from '../src/project-service.js';
import { addQuestion } from '../src/questions.js';
import { addDependencies, editTask, listTasks, moveTask } from '../src/tasks.js';
import { type HumanConfirmation } from '../src/trusted/index.js';
import { approve } from './approve.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };
const id = (ref: string) => Number(ref.slice(2));
type Reported = Array<{ title: string; status?: string }>;

describe('what a package does to task statuses', () => {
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
  const task = (title: string) => listTasks(ctx).find((t) => t.title === title)!;
  const statuses = () => Object.fromEntries(listTasks(ctx).map((t) => [t.title, t.status]));
  const propose = (tasks: Reported) => proposePhase(ctx, { key: 'F1', name: 'One', state: 'in_progress', tasks }, 'agent:x');
  const items = (p: ReturnType<typeof propose>) => getImport(ctx, id(p.target)).phases[0]!.items;
  const confirm = (p: ReturnType<typeof propose>) => approve(ctx, id(p.approval.ref), human);
  const depend = (title: string, on: string) => addDependencies(ctx, id(task(title).ref), [id(task(on).ref)], task(title).version, 'agent:x');
  /** Approves the package and checks that every task ended as the preview said. */
  const applyAsShown = (tasks: Reported) => {
    const p = propose(tasks);
    const shown = items(p);
    confirm(p);
    const after = statuses();
    for (const i of shown) expect(after[i.title], i.title).toBe(i.to);
    // K8: the applied package says the same, with the task each item became.
    expect(items(p).map((i) => [i.title, i.from, i.to, i.unmet, i.task])).toEqual(shown.map((i) => [i.title, i.from, i.to, i.unmet, task(i.title).ref]));
    return shown;
  };

  it('K8: an applied package keeps saying what it did, and how the task stands now', () => {
    const p = propose([{ title: 'A', status: 'ready' }]);
    confirm(p);
    expect(items(p)[0]).toMatchObject({ from: null, to: 'ready', now: null });
    const a = task('A');
    moveTask(ctx, id(a.ref), 'blocked', a.version, 'agent:x');
    expect(items(p)[0]).toMatchObject({ from: null, to: 'ready', now: 'blocked' });
  });

  it('K8: a package applied before results were kept shows the task as it is now', () => {
    const p = propose([{ title: 'A', status: 'done' }]);
    confirm(p);
    ctx.conn.sqlite.prepare("UPDATE imports SET payload = json_remove(payload, '$.applied')").run();
    ctx.conn.sqlite.prepare("UPDATE tasks SET status = 'in_progress'").run();
    expect(items(p)[0]).toMatchObject({ task: 'T-1', to: 'in_progress' });
  });

  it('K8: an applied package shows a decision it left alone as it is, not as the package worded it', () => {
    const decide = (decision: string) => proposeImport(ctx, { title: 'p', decisions: [{ key: 'd', title: 'T', decision }] }, 'agent:x');
    confirm(decide('First'));
    const later = decide('Second');
    confirm(later);
    expect(getImport(ctx, id(later.target)).decisions).toEqual([expect.objectContaining({ decision: 'First', existing: true })]);
  });

  it('K6: keeps a task whose dependency is not done, and says why', () => {
    confirm(propose([{ title: 'A' }, { title: 'B', status: 'ready' }]));
    depend('B', 'A');
    expect(applyAsShown([{ title: 'B', status: 'done' }])).toEqual([expect.objectContaining({ from: 'ready', to: 'ready', unmet: ['depends on T-1 (backlog): A'] })]);
    expect(statuses()).toEqual({ A: 'backlog', B: 'ready' });
  });

  it('K6: keeps a task with an open blocking question, and says why', () => {
    confirm(propose([{ title: 'B', status: 'in_progress' }]));
    addQuestion(ctx, { text: 'May we?', blocking: true, taskId: id(task('B').ref) }, 'agent:x');
    expect(applyAsShown([{ title: 'B', status: 'done' }])[0]).toMatchObject({ to: 'in_progress', unmet: ['blocking question Q-1 is open: May we?'] });
    addQuestion(ctx, { text: 'Nice to know', blocking: false, taskId: id(task('B').ref) }, 'agent:x');
    expect(task('B').status).toBe('in_progress');
  });

  it('K6: still completes a task that nothing blocks', () => {
    confirm(propose([{ title: 'B', status: 'ready' }]));
    expect(applyAsShown([{ title: 'B', status: 'done' }, { title: 'New', status: 'done' }]).map((i) => [i.to, i.unmet])).toEqual([
      ['done', []],
      ['done', []],
    ]);
  });

  it('K6: a dependency that itself stays open keeps the whole chain open', () => {
    confirm(propose([{ title: 'A' }, { title: 'B' }, { title: 'C' }, { title: 'D' }]));
    depend('B', 'A');
    depend('C', 'B');
    depend('D', 'C');
    applyAsShown([{ title: 'D', status: 'done' }, { title: 'C', status: 'done' }, { title: 'B', status: 'done' }]);
    expect(statuses()).toEqual({ A: 'backlog', B: 'backlog', C: 'backlog', D: 'backlog' });
  });

  it.each([[['A', 'B']], [['B', 'A']]])('K7: finishes a task together with its dependency, listed in the order %s', (order) => {
    confirm(propose([{ title: 'A', status: 'in_progress' }, { title: 'B', status: 'in_progress' }]));
    depend('B', 'A');
    expect(applyAsShown(order.map((title) => ({ title, status: 'done' }))).map((i) => i.to)).toEqual(['done', 'done']);
  });

  it.each([[['A', 'B']], [['B', 'A']]])('K7: does not send a task to review while the package reopens its dependency, order %s', (order) => {
    confirm(propose([{ title: 'A', status: 'done' }, { title: 'B', status: 'in_progress' }]));
    editTask(ctx, id(task('B').ref), { acceptanceCriteria: ['ok'], requiresReview: true }, task('B').version, 'agent:x');
    depend('B', 'A');
    const wanted: Record<string, string> = { A: 'in_progress', B: 'done' };
    applyAsShown(order.map((title) => ({ title, status: wanted[title]! })));
    expect(statuses()).toEqual({ A: 'in_progress', B: 'in_progress' });
  });

  it('K7: a task that goes to review does not count as done for the tasks after it', () => {
    confirm(propose([{ title: 'A', status: 'in_progress' }, { title: 'B', status: 'in_progress' }]));
    editTask(ctx, id(task('A').ref), { acceptanceCriteria: ['ok'], requiresReview: true }, task('A').version, 'agent:x');
    depend('B', 'A');
    applyAsShown([{ title: 'A', status: 'done' }, { title: 'B', status: 'done' }]);
    expect(statuses()).toEqual({ A: 'in_review', B: 'in_progress' });
  });

  it('K7: the preview equals the result for many mixed packages', () => {
    const titles = ['A', 'B', 'C', 'D', 'E', 'F'];
    const reported = ['backlog', 'ready', 'in_progress', 'blocked', 'done', 'done', 'done', undefined];
    let seed = 7;
    const next = (n: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n);
    confirm(propose(titles.map((title) => ({ title }))));
    for (const t of ['B', 'E']) editTask(ctx, id(task(t).ref), { acceptanceCriteria: ['ok'], requiresReview: true }, task(t).version, 'agent:x');
    for (const [a, b] of [['B', 'A'], ['C', 'B'], ['D', 'A'], ['E', 'D'], ['F', 'C'], ['F', 'E']] as const) depend(a, b);
    for (let n = 0; n < 60; n += 1) {
      const some = titles.filter(() => next(3) > 0).sort(() => next(3) - 1);
      const before = statuses();
      const pick = some.map((title) => ({ title, status: reported[next(reported.length)] }));
      applyAsShown(pick.map(({ title, status }) => (status === undefined ? { title } : { title, status })));
      // Nothing became done over an open dependency.
      const after = statuses();
      for (const t of listTasks(ctx)) {
        if (after[t.title] !== 'done' || before[t.title] === 'done') continue;
        for (const d of t.dependsOn) expect(listTasks(ctx).find((x) => x.ref === d)!.status, `${t.title} after ${n}`).toBe('done');
      }
    }
  });
});
