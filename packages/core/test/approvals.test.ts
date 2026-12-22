import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyJournal } from '@projectbrain/db';
import { VersionConflictError, type ProposalResult } from '@projectbrain/shared';
import { archive, reject, type HumanConfirmation } from '../src/trusted/index.js';
import { approve } from './approve.js';
import { proposeDecision, proposeMemory, proposeRule } from '../src/proposals.js';
import { getApproval, getDecision, getMemoryEntry, getRule, listApprovals, listDecisions } from '../src/queries.js';
import { addTask, getTask, moveTask, editTask, submitEvidence } from '../src/tasks.js';
import { addQuestion, answerQuestion, closeQuestion, listQuestions } from '../src/questions.js';
import { getStatus, initProject } from '../src/project-service.js';
import type { ProjectContext } from '../src/context.js';
import { CANARY, makeTsApp, removeDir, tempDir } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };
const idOf = (r: ProposalResult) => Number(r.approval.ref.slice(2));

describe('approval policy', () => {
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

  it('keeps an architecture decision inactive until a person approves it', () => {
    const p = proposeDecision(ctx, { title: 'Use SQLite', decision: 'Store project memory in a local SQLite file' }, 'agent:codex');
    expect(p.target).toBe('D-1');
    expect(getDecision(ctx, 1)).toMatchObject({ status: 'proposed', verification: 'unverified', proposedBy: 'agent:codex' });
    expect(listApprovals(ctx).map((a) => a.ref)).toEqual([p.approval.ref]);

    const resolved = approve(ctx, idOf(p), human);
    expect(resolved).toMatchObject({ status: 'approved', resolvedBy: 'cli:user', confirmationChannel: 'cli-tty' });
    expect(getDecision(ctx, 1)).toMatchObject({ status: 'active', verification: 'user_approved' });
    expect(listApprovals(ctx)).toEqual([]);
  });

  it('keeps a rejected proposal rejected', () => {
    const p = proposeRule(ctx, { text: 'Never edit generated migrations by hand' }, 'agent:claude-code');
    reject(ctx, idOf(p), 'Too strict for now', human);
    expect(getRule(ctx, 1)).toMatchObject({ status: 'rejected' });
    expect(() => approve(ctx, idOf(p), human)).toThrow(/already rejected/);
    expect(() => reject(ctx, idOf(p), 'again', human)).toThrow(/already rejected/);
    expect(getRule(ctx, 1).status).toBe('rejected');
  });

  it('cannot approve twice', () => {
    const p = proposeRule(ctx, { text: 'Run pnpm test before finishing a task', severity: 'advisory' }, 'cli:user');
    approve(ctx, idOf(p), human);
    expect(() => approve(ctx, idOf(p), human)).toThrow(/already approved/);
  });

  it('refuses a confirmation that did not come from an interactive terminal', () => {
    const p = proposeRule(ctx, { text: 'x rule' }, 'cli:user');
    expect(() => approve(ctx, idOf(p), { ...human, channel: 'mcp' as 'cli-tty' })).toThrow(/interactive terminal/);
    expect(() => approve(ctx, idOf(p), { ...human, code: '' })).toThrow(/interactive terminal/);
    expect(getRule(ctx, 1).status).toBe('proposed');
  });

  it('supersedes the old decision only when the new one is approved', () => {
    approve(ctx, idOf(proposeDecision(ctx, { title: 'Use REST', decision: 'REST API' }, 'cli:user')), human);
    const p = proposeDecision(ctx, { title: 'Use GraphQL', decision: 'GraphQL API', supersedes: 1 }, 'agent:codex');
    expect(p.approval.action).toBe('supersede');
    expect(getDecision(ctx, 1).status).toBe('active');
    expect(getApproval(ctx, idOf(p)).replaces?.ref).toBe('D-1');

    approve(ctx, idOf(p), human);
    expect(getDecision(ctx, 1)).toMatchObject({ status: 'superseded', supersededBy: 'D-2' });
    expect(getDecision(ctx, 2)).toMatchObject({ status: 'active', supersedes: 'D-1' });
    expect(listDecisions(ctx).map((d) => d.ref)).toEqual(['D-2']);
  });

  it('refuses to supersede a decision that is not active', () => {
    proposeDecision(ctx, { title: 'Draft', decision: 'not approved yet' }, 'cli:user');
    expect(() => proposeDecision(ctx, { title: 'B', decision: 'b', supersedes: 1 }, 'cli:user')).toThrow(/only an active decision/);
  });

  it('archives an active rule after confirmation', () => {
    approve(ctx, idOf(proposeRule(ctx, { text: 'Old rule' }, 'cli:user')), human);
    archive(ctx, { entity: 'rule', id: 1 }, 'no longer relevant', human);
    expect(getRule(ctx, 1).status).toBe('archived');
    expect(() => archive(ctx, { entity: 'task', id: 1 }, 'x', human)).toThrow(/only memory entries/);
  });

  it('marks approved memory stale when its source file changes', () => {
    const p = proposeMemory(ctx, { kind: 'fact', summary: 'README describes the fixture', key: 'docs.fixture', sourcePath: 'README.md' }, 'agent:codex');
    approve(ctx, idOf(p), human);
    expect(getMemoryEntry(ctx, Number(p.target.slice(2)))).toMatchObject({ status: 'active', verification: 'user_approved' });

    writeFileSync(join(root, 'README.md'), '# Changed\n');
    const status = getStatus(ctx);
    expect(status.freshness.newlyStale.map((s) => s.ref)).toContain(p.target);
    expect(getMemoryEntry(ctx, Number(p.target.slice(2))).status).toBe('stale');

    // Re-running discovery refreshes discovery facts but not the human-approved entry.
    const again = initProject(root);
    again.ctx.close();
    expect(getMemoryEntry(ctx, Number(p.target.slice(2))).status).toBe('stale');
  });

  it('refuses secrets and paths outside the repository as memory sources', () => {
    expect(() => proposeMemory(ctx, { kind: 'fact', summary: 'key', sourcePath: '.env' }, 'agent:x')).toThrow(/secret deny list/);
    expect(() => proposeMemory(ctx, { kind: 'fact', summary: 'key', sourcePath: '../outside.txt' }, 'agent:x')).toThrow(/outside the repository/);
    expect(() => proposeMemory(ctx, { kind: 'fact', summary: 'key', sourcePath: 'missing.txt' }, 'agent:x')).toThrow(/not a file/);
    expect(listApprovals(ctx)).toEqual([]);
  });

  it('rejects duplicate keys and invalid input with readable errors', () => {
    expect(() => proposeMemory(ctx, { kind: 'fact', summary: 'dup', key: 'node.package@.' }, 'agent:x')).toThrow(/already used by M-/);
    expect(() => proposeDecision(ctx, { title: '', decision: 'x' }, 'cli:user')).toThrow(/title/);
    expect(() => proposeRule(ctx, { text: 'ok' }, 'not an actor!')).toThrow(/actor/);
  });

  it('records every change in an intact journal and keeps secrets out of it', () => {
    approve(ctx, idOf(proposeRule(ctx, { text: 'A rule' }, 'cli:user')), human);
    reject(ctx, idOf(proposeDecision(ctx, { title: 'T', decision: 'D' }, 'cli:user')), 'no', human);
    const events = ctx.conn.sqlite.prepare('SELECT type, payload FROM events ORDER BY seq').all() as Array<{ type: string; payload: string }>;
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['rule.proposed', 'approval.requested', 'rule.approved', 'approval.approved', 'decision.rejected', 'approval.rejected']),
    );
    expect(JSON.stringify(events)).not.toContain(CANARY);
    expect(verifyJournal(ctx.db, ctx.projectId).ok).toBe(true);
  });
});

describe('tasks and questions', () => {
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

  it('follows the allowed transitions', () => {
    const t = addTask(ctx, { title: 'Implement init', acceptanceCriteria: ['tests pass'] }, 'cli:user');
    expect(t).toMatchObject({ ref: 'T-1', status: 'backlog', version: 1, acceptanceCriteria: ['tests pass'] });
    expect(() => moveTask(ctx, 1, 'done', 1, 'agent:codex')).toThrow(/cannot move from backlog to done/);
    const ready = moveTask(ctx, 1, 'ready', 1, 'agent:codex');
    const started = moveTask(ctx, 1, 'in_progress', ready.version, 'agent:codex');
    // Sprint 4: done needs evidence for every acceptance criterion (evidence does not bump the version).
    submitEvidence(ctx, 1, { kind: 'test', summary: 'pnpm test: all passed' }, 'agent:codex');
    const done = moveTask(ctx, 1, 'done', started.version, 'agent:codex');
    expect(done).toMatchObject({ status: 'done', version: 4 });
    expect(() => moveTask(ctx, 1, 'flying', 4, 'agent:codex')).toThrow(/invalid input/);
  });

  it('rejects stale writes instead of overwriting', () => {
    addTask(ctx, { title: 'Shared task' }, 'cli:user');
    // Two agents read version 1.
    moveTask(ctx, 1, 'ready', 1, 'agent:codex');
    expect(() => moveTask(ctx, 1, 'blocked', 1, 'agent:claude-code')).toThrow(VersionConflictError);
    expect(() => editTask(ctx, 1, { title: 'Renamed' }, 1, 'agent:claude-code')).toThrow(VersionConflictError);
    expect(getTask(ctx, 1)).toMatchObject({ status: 'ready', title: 'Shared task', version: 2 });
  });

  it('tracks open, blocking and answered questions', () => {
    addTask(ctx, { title: 'Auth' }, 'cli:user');
    const q = addQuestion(ctx, { text: 'Which OAuth provider?', blocking: true, taskId: 1 }, 'agent:codex');
    expect(q).toMatchObject({ ref: 'Q-1', status: 'open', blocking: true, task: 'T-1' });
    expect(getStatus(ctx).questions).toEqual({ open: 1, blocking: 1 });
    answerQuestion(ctx, 1, { answer: 'GitHub' }, 1, 'cli:user');
    expect(listQuestions(ctx)).toEqual([]);
    expect(listQuestions(ctx, { includeClosed: true })[0]).toMatchObject({ status: 'answered', answer: 'GitHub', answeredBy: 'cli:user' });
    closeQuestion(ctx, 1, 2, 'cli:user');
    expect(() => closeQuestion(ctx, 1, 3, 'cli:user')).toThrow(/already closed/);
    expect(() => addQuestion(ctx, { text: 'x', taskId: 99 }, 'cli:user')).toThrow(/T-99 does not exist/);
  });

  it('shows work counts in status', () => {
    addTask(ctx, { title: 'a', status: 'ready' }, 'cli:user');
    addTask(ctx, { title: 'b' }, 'cli:user');
    approve(ctx, idOf(proposeRule(ctx, { text: 'mandatory rule' }, 'cli:user')), human);
    proposeRule(ctx, { text: 'advisory', severity: 'advisory' }, 'cli:user');
    const s = getStatus(ctx);
    expect(s.tasks).toMatchObject({ backlog: 1, ready: 1 });
    expect(s.rules).toEqual({ active: 1, mandatory: 1 });
    expect(s.approvals.pending).toBe(1);
  });
});
