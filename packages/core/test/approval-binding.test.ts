import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PbError } from '@projectbrain/shared';
import type { ProjectContext } from '../src/context.js';
import { proposeImport } from '../src/imports.js';
import { proposeDecision, proposeMemory, proposeRule } from '../src/proposals.js';
import { approvalDigest, getApproval } from '../src/queries.js';
import { initProject } from '../src/project-service.js';
import { addDependencies, addTask, editTask, getTaskDetail, moveTask, submitEvidence } from '../src/tasks.js';
import { approve, type HumanConfirmation } from '../src/trusted/index.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'ABC234', actor: 'cli:user' };
const num = (ref: string) => Number(ref.slice(2));

describe('an approval stands for what was shown (K9)', () => {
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
  const codeOf = (fn: () => unknown): string | undefined => {
    try {
      fn();
    } catch (err) {
      return err instanceof PbError ? err.code : String(err);
    }
    return undefined;
  };
  const sql = (text: string) => ctx.conn.sqlite.prepare(text).run();
  const events = () => (ctx.conn.sqlite.prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n;
  const inReview = () => {
    const t = num(addTask(ctx, { title: 'T', acceptanceCriteria: ['works'], status: 'ready', requiresReview: true }, 'agent:x').ref);
    moveTask(ctx, t, 'in_progress', 1, 'agent:x');
    submitEvidence(ctx, t, { kind: 'test', summary: 'ok', details: 'log' }, 'agent:x');
    moveTask(ctx, t, 'in_review', 2, 'agent:x');
    return { t, a: num(getTaskDetail(ctx, t).pendingReview!) };
  };

  /** Shows the request, lets `change` happen, then approves what was shown. */
  const refusedAfter = (id: number, change: () => unknown) => {
    const shown = digest(id);
    change();
    const before = events();
    expect(codeOf(() => approve(ctx, id, human, shown))).toBe('APPROVAL_STALE');
    expect(getApproval(ctx, id).approval.status).toBe('pending');
    expect(events()).toBe(before);
    expect(approve(ctx, id, human, digest(id)).status).toBe('approved');
  };

  it('accepts an unchanged request, and only with its digest', () => {
    const id = num(proposeRule(ctx, { text: 'R', severity: 'mandatory' }, 'agent:x').approval.ref);
    for (const wrong of ['', 'x', undefined as unknown as string]) expect(codeOf(() => approve(ctx, id, human, wrong))).toBe('APPROVAL_STALE');
    expect(approve(ctx, id, human, digest(id)).status).toBe('approved');
  });

  it('refuses the digest of another request', () => {
    const a = num(proposeRule(ctx, { text: 'A', severity: 'advisory' }, 'agent:x').approval.ref);
    const b = num(proposeRule(ctx, { text: 'B', severity: 'advisory' }, 'agent:x').approval.ref);
    expect(codeOf(() => approve(ctx, b, human, digest(a)))).toBe('APPROVAL_STALE');
  });

  it('notices a changed rule, memory entry and replaced decision', () => {
    refusedAfter(num(proposeRule(ctx, { text: 'R', severity: 'advisory' }, 'agent:x').approval.ref), () => sql("UPDATE rules SET severity = 'mandatory'"));
    const m = num(proposeMemory(ctx, { kind: 'fact', summary: 'S', key: 'k' }, 'agent:x').approval.ref);
    refusedAfter(m, () => sql("UPDATE memory_entries SET fact_key = 'other' WHERE fact_key = 'k'"));
    const old = proposeDecision(ctx, { title: 'Old', decision: 'O' }, 'agent:x');
    approve(ctx, num(old.approval.ref), human, digest(num(old.approval.ref)));
    const next = proposeDecision(ctx, { title: 'New', decision: 'N', supersedes: num(old.target) }, 'agent:x');
    refusedAfter(num(next.approval.ref), () => sql("UPDATE decisions SET decision = 'changed' WHERE title = 'Old'"));
  });

  it('notices a task that was edited in review', () => {
    const { t, a } = inReview();
    refusedAfter(a, () => editTask(ctx, t, { description: 'more' }, getTaskDetail(ctx, t).task.version, 'agent:x'));
  });

  it('is not disturbed by the tasks that wait for the reviewed one', () => {
    const { t, a } = inReview();
    const shown = digest(a);
    const later = addTask(ctx, { title: 'Later' }, 'agent:x');
    addDependencies(ctx, num(later.ref), [t], later.version, 'agent:x');
    expect(approve(ctx, a, human, shown).status).toBe('approved');
  });

  it('notices that a task an import touches moved, also through another import', () => {
    const plan = (title: string, status: 'ready' | 'in_progress') => ({ title, phases: [{ key: 'F1', name: 'One', state: 'planned' as const, tasks: [{ title: 'Ship', status }] }] });
    const propose = (title: string, status: 'ready' | 'in_progress') => num(proposeImport(ctx, plan(title, status), 'agent:x').approval.ref);
    const first = propose('first', 'ready');
    const second = propose('second', 'in_progress');
    refusedAfter(second, () => approve(ctx, first, human, digest(first)));
    refusedAfter(propose('third', 'ready'), () => moveTask(ctx, 1, 'blocked', getTaskDetail(ctx, 1).task.version, 'agent:x'));
  });
});
