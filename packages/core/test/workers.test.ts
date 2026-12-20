import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { taskWorkers, WORKING_MINUTES } from '../src/activity.js';
import type { ProjectContext } from '../src/context.js';
import { initProject } from '../src/project-service.js';
import { addTask, moveTask } from '../src/tasks.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

describe('who is working on a task', () => {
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

  it('is the agent behind the latest step, working now while it was active recently', () => {
    const a = addTask(ctx, { title: 'Checkout', acceptanceCriteria: ['works'], status: 'ready' }, 'agent:codex');
    const b = addTask(ctx, { title: 'Cart', acceptanceCriteria: ['works'], status: 'ready' }, 'agent:codex');
    addTask(ctx, { title: 'Untouched', acceptanceCriteria: ['works'], status: 'ready' }, 'cli:user');
    moveTask(ctx, 1, 'in_progress', a.version, 'agent:codex');
    // Another agent takes over the second task; a person's step does not make them the worker.
    const moved = moveTask(ctx, 2, 'in_progress', b.version, 'agent:claude-code');
    moveTask(ctx, 2, 'blocked', moved.version, 'cli:user');

    const now = taskWorkers(ctx, [a.ref, b.ref, 'T-3', 'T-99', 'bogus']);
    expect(now.get(a.ref)).toMatchObject({ actor: 'agent:codex', active: true });
    expect(now.get(b.ref)).toMatchObject({ actor: 'agent:claude-code', active: true });
    expect(now.has('T-3')).toBe(false);
    expect(now.has('T-99')).toBe(false);

    // Later than the window, the same agent is shown as the last worker, not as working now.
    const later = taskWorkers(ctx, [a.ref], Date.now() + (WORKING_MINUTES + 1) * 60_000);
    expect(later.get(a.ref)).toMatchObject({ actor: 'agent:codex', active: false });
    expect(taskWorkers(ctx, [])).toEqual(new Map());
  });
});
