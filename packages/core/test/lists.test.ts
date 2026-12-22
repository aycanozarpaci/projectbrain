import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectContext } from '../src/context.js';
import { addHandoff } from '../src/handoff.js';
import { activityByDay, listAuthors, pageApprovals, pageDecisions, pageEvents, pageHandoffs, pageMemory, pageQuestions, pageRules, recapSince, taskSteps } from '../src/lists.js';
import { initProject } from '../src/project-service.js';
import { proposeDecision, proposeMemory, proposeRule } from '../src/proposals.js';
import { addQuestion, answerQuestion } from '../src/questions.js';
import { addTask, moveTask } from '../src/tasks.js';
import { reject, type HumanConfirmation } from '../src/trusted/index.js';
import { approve } from './approve.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };
const refs = (r: { items: Array<{ ref: string }> }) => r.items.map((x) => x.ref);

describe('long lists, a page at a time', () => {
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

  it('pages decisions newest first and never reads past the last page', () => {
    for (let i = 1; i <= 60; i += 1) proposeDecision(ctx, { title: `Choice ${i}`, decision: `Do ${i}` }, i % 2 ? 'agent:codex' : 'agent:claude-code');
    const first = pageDecisions(ctx, {}, { limit: 25 });
    expect(first).toMatchObject({ total: 60, all: 60, page: 1, pages: 3, limit: 25, counts: { proposed: 60 } });
    expect(refs(first)[0]).toBe('D-60');
    expect(refs(pageDecisions(ctx, {}, { limit: 25, page: 3 }))).toEqual(Array.from({ length: 10 }, (_, i) => `D-${10 - i}`));
    expect(pageDecisions(ctx, {}, { limit: 25, page: 99 }).page).toBe(3);
    // A page size nobody offers is held within bounds, so one request cannot read everything.
    expect(pageDecisions(ctx, {}, { limit: 100_000 }).limit).toBeLessThanOrEqual(200);
    expect(pageDecisions(ctx, {}, { limit: -5, page: -1 })).toMatchObject({ page: 1 });
  });

  it('filters decisions by text, reference, author and status, and counts every status', () => {
    const one = proposeDecision(ctx, { title: 'Use 100% SQLite', decision: 'One file' }, 'agent:codex');
    proposeDecision(ctx, { title: 'Use pnpm', decision: 'Workspaces', context: 'SQLite builds need it' }, 'agent:claude-code');
    const three = proposeDecision(ctx, { title: 'Use Redis', decision: 'Cache' }, 'agent:codex');
    approve(ctx, Number(one.approval.ref.slice(2)), human);
    reject(ctx, Number(three.approval.ref.slice(2)), 'Not needed', human);
    expect(refs(pageDecisions(ctx, { text: 'sqlite' }))).toEqual(['D-2', 'D-1']);
    expect(refs(pageDecisions(ctx, { text: 'd-1' }))).toEqual(['D-1']);
    // % and _ are text here, not wildcards.
    expect(refs(pageDecisions(ctx, { text: '100%' }))).toEqual(['D-1']);
    expect(refs(pageDecisions(ctx, { text: '%' }))).toEqual(['D-1']);
    expect(refs(pageDecisions(ctx, { by: 'agent:codex' }))).toEqual(['D-3', 'D-1']);
    const active = pageDecisions(ctx, { statuses: ['active'] });
    expect(refs(active)).toEqual(['D-1']);
    expect(active.counts).toEqual({ active: 1, proposed: 1, rejected: 1 });
    expect(active.all).toBe(3);
    expect(listAuthors(ctx, 'decisions')).toEqual(['agent:claude-code', 'agent:codex']);
  });

  it('filters rules, memory, questions, notes, requests and the journal', () => {
    proposeRule(ctx, { text: 'Always test', severity: 'mandatory' }, 'agent:codex');
    proposeRule(ctx, { text: 'Prefer small files', severity: 'advisory', scope: 'src/**' }, 'agent:codex');
    expect(refs(pageRules(ctx, { severity: 'advisory' }))).toEqual(['R-2']);
    expect(refs(pageRules(ctx, { text: 'src/' }))).toEqual(['R-2']);

    proposeMemory(ctx, { kind: 'assumption', summary: 'The queue is empty at night' }, 'agent:codex');
    expect(pageMemory(ctx, { kind: 'assumption' }).total).toBe(1);

    addTask(ctx, { title: 'Checkout', status: 'ready' }, 'agent:codex');
    const q = addQuestion(ctx, { text: 'Which provider?', blocking: true, taskId: 1 }, 'agent:codex');
    addQuestion(ctx, { text: 'Which colour?' }, 'agent:codex');
    answerQuestion(ctx, Number(q.ref.slice(2)), { answer: 'Stripe' }, q.version, 'cli:user');
    expect(refs(pageQuestions(ctx, { statuses: ['open'] }))).toEqual(['Q-2']);
    expect(refs(pageQuestions(ctx, { text: 'stripe' }))).toEqual(['Q-1']);
    expect(refs(pageQuestions(ctx, { blocking: true }))).toEqual(['Q-1']);

    addHandoff(ctx, { text: 'Half done', taskId: 1 }, 'agent:codex');
    addHandoff(ctx, { text: 'Whole project note' }, 'agent:claude-code');
    expect(refs(pageHandoffs(ctx, { taskId: null }))).toEqual(['H-2']);
    expect(refs(pageHandoffs(ctx, { by: 'agent:codex' }))).toEqual(['H-1']);

    expect(pageApprovals(ctx, { target: 'rule' }).total).toBe(2);
    expect(refs(pageApprovals(ctx, { statuses: ['pending'] }, { oldestFirst: true }))[0]).toBe('A-1');

    const events = pageEvents(ctx, { types: ['question.'] });
    expect(events.items.every((e) => e.type.startsWith('question.'))).toBe(true);
    expect(events.total).toBe(3);
    expect(pageEvents(ctx, { from: '2999-01-01T00:00:00.000Z' }).total).toBe(0);
    expect(pageEvents(ctx, { by: 'cli:user', types: ['question.'] }).total).toBe(1);
  });

  it('tells what agents did since a visit, and how a task went', () => {
    const before = new Date(Date.now() - 1000).toISOString();
    const t = addTask(ctx, { title: 'Small fix', acceptanceCriteria: ['works'], status: 'ready' }, 'agent:codex');
    moveTask(ctx, 1, 'in_progress', t.version, 'agent:codex');
    proposeDecision(ctx, { title: 'Use SQLite', decision: 'One file' }, 'agent:claude-code');
    addHandoff(ctx, { text: 'Started', taskId: 1 }, 'agent:codex');
    const r = recapSince(ctx, before);
    expect([...r.agents].sort()).toEqual(['agent:claude-code', 'agent:codex']);
    expect(r).toMatchObject({ finished: 0, toReview: 0, decisions: 1, notes: 1, questions: 0 });
    expect(recapSince(ctx, new Date(Date.now() + 60_000).toISOString()).events).toBe(0);

    expect(taskSteps(ctx, 1).filter((x) => x.type === 'task.status_changed').map((x) => x.to)).toEqual(['in_progress']);

    const today = activityByDay(ctx, 7);
    expect(today).toHaveLength(1);
    expect(today[0]!.events).toBeGreaterThan(today[0]!.agents);
  });
});
