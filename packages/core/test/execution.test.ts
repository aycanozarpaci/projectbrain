import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ExportSnapshot, isPbError, PbError } from '@projectbrain/shared';
import { initProject } from '../src/project-service.js';
import type { ProjectContext } from '../src/context.js';
import {
  addDependencies,
  addTask,
  editTask,
  getTask,
  getTaskDetail,
  listEvidence,
  moveTask,
  nextWork,
  removeDependencies,
  requestMissingReviews,
  submitEvidence,
} from '../src/tasks.js';
import { addQuestion, answerQuestion, getQuestion } from '../src/questions.js';
import { getApproval, listApprovals } from '../src/queries.js';
import { listHandoffs } from '../src/handoff.js';
import { listPhases } from '../src/phases.js';
import { proposeDecision } from '../src/proposals.js';
import { runDoctor } from '../src/doctor.js';
import { exportSnapshot, renderExportMarkdown } from '../src/export.js';
import { getContext } from '../src/context-engine.js';
import { addPhase, editPhase, reject, removePhase, waiveTaskReview, type HumanConfirmation } from '../src/trusted/index.js';
import { approve } from './approve.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };
const agent = 'agent:codex';

/** Runs `fn` and returns the PbError it throws. */
function errorOf(fn: () => unknown): PbError {
  try {
    fn();
  } catch (err) {
    if (isPbError(err)) return err;
    throw err;
  }
  throw new Error('expected an error');
}

describe('execution', () => {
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

  /** A ready task with the given criteria. */
  const task = (title: string, criteria: string[] = ['works'], extra: Record<string, unknown> = {}) =>
    addTask(ctx, { title, acceptanceCriteria: criteria, status: 'ready', ...extra }, 'cli:user');
  const v = (id: number) => getTask(ctx, id).version;
  const start = (id: number) => moveTask(ctx, id, 'in_progress', v(id), agent);
  const prove = (id: number, criteria?: number[]) => submitEvidence(ctx, id, { kind: 'test', summary: 'pnpm test passed', criteria }, agent);
  const finish = (id: number, to: 'done' | 'in_review' = 'done') => moveTask(ctx, id, to, v(id), agent);
  const complete = (id: number) => {
    start(id);
    prove(id);
    return finish(id);
  };

  describe('dependencies', () => {
    it('rejects self, direct and indirect cycles and changes nothing', () => {
      task('A');
      task('B', ['works'], { dependsOn: [1] });
      task('C', ['works'], { dependsOn: [2] });

      expect(errorOf(() => addDependencies(ctx, 1, [1], v(1), agent)).code).toBe('DEPENDENCY_CYCLE');
      expect(errorOf(() => addDependencies(ctx, 1, [2], v(1), agent)).message).toContain('T-1 -> T-2 -> T-1');
      const indirect = errorOf(() => addDependencies(ctx, 1, [3], v(1), agent));
      expect(indirect.code).toBe('DEPENDENCY_CYCLE');
      expect(indirect.details?.cycle).toEqual(['T-1', 'T-3', 'T-2', 'T-1']);
      expect(getTask(ctx, 1)).toMatchObject({ dependsOn: [], version: 1 });

      // A batch with one bad edge adds none of them.
      task('D');
      expect(() => addDependencies(ctx, 1, [4, 3], v(1), agent)).toThrow(/cycle/);
      expect(getTask(ctx, 1).dependsOn).toEqual([]);
      expect(getTask(ctx, 3).dependsOn).toEqual(['T-2']);
    });

    it('cannot depend on a missing task, and can remove dependencies', () => {
      task('A');
      expect(errorOf(() => addTask(ctx, { title: 'B', dependsOn: [9] }, agent)).code).toBe('NOT_FOUND');
      task('B', ['works'], { dependsOn: [1] });
      expect(errorOf(() => removeDependencies(ctx, 2, [3], v(2), agent)).code).toBe('NOT_FOUND');
      expect(removeDependencies(ctx, 2, [1], v(2), agent).dependsOn).toEqual([]);
    });

    it('keeps a task from starting before its dependencies are done', () => {
      task('Schema');
      task('API', ['works'], { dependsOn: [1] });
      const err = errorOf(() => start(2));
      expect(err.code).toBe('GATE_FAILED');
      expect(err.details?.unmet).toEqual(['depends on T-1 (ready): Schema']);
      expect(nextWork(ctx)).toMatchObject({ ready: [{ ref: 'T-1' }], waiting: [{ task: { ref: 'T-2' }, waitingFor: ['T-1'] }] });

      complete(1);
      expect(start(2).status).toBe('in_progress');
    });
  });

  describe('completion gate', () => {
    it('needs acceptance criteria', () => {
      addTask(ctx, { title: 'Vague', status: 'ready' }, agent);
      start(1);
      expect(errorOf(() => finish(1)).details?.unmet).toEqual(['no acceptance criteria: agree on them and add them before finishing']);
    });

    it('needs evidence for every criterion, an attestation per round', () => {
      task('Login', ['GitHub login works', 'tests cover the callback']);
      expect(errorOf(() => prove(1)).message).toMatch(/while a task is in_progress/);
      start(1);
      expect(errorOf(() => prove(1, [3])).message).toMatch(/no criterion 3/);
      prove(1, [1]);
      const partial = errorOf(() => finish(1));
      expect(partial.code).toBe('GATE_FAILED');
      expect(partial.details?.unmet).toEqual(['no evidence for criterion 2: tests cover the callback']);
      expect(errorOf(() => finish(1, 'in_review')).code).toBe('GATE_FAILED');

      prove(1, [2]);
      expect(getTaskDetail(ctx, 1).gate).toMatchObject({ passed: true, criteria: [{ evidence: ['E-1'] }, { evidence: ['E-2'] }] });

      // Changing the criteria starts a new round: the old evidence stays visible but no longer counts.
      const edited = editTask(ctx, 1, { acceptanceCriteria: ['GitHub login works', 'tests cover the callback', 'docs updated'] }, v(1), agent);
      expect(edited.evidenceRound).toBe(2);
      expect(getTaskDetail(ctx, 1).gate.passed).toBe(false);
      expect(listEvidence(ctx, 1).map((e) => e.current)).toEqual([false, false]);
      prove(1);
      expect(finish(1).status).toBe('done');
      // Editing the title does not start a new round; editing criteria of a done task is refused.
      expect(errorOf(() => editTask(ctx, 1, { acceptanceCriteria: ['other'] }, v(1), agent)).code).toBe('INVALID_STATE');
    });

    it('is blocked by an open blocking question on the task', () => {
      task('Login');
      start(1);
      prove(1);
      const q = addQuestion(ctx, { text: 'Which scopes?', blocking: true, taskId: 1 }, agent);
      expect(errorOf(() => finish(1)).details?.unmet).toEqual(['blocking question Q-1 is open: Which scopes?']);
      answerQuestion(ctx, 1, { answer: 'read:user' }, q.version, 'cli:user');
      expect(getQuestion(ctx, 1).status).toBe('answered');
      expect(finish(1).status).toBe('done');
    });

    it('starts a new evidence round when a done task is reopened', () => {
      task('Login');
      complete(1);
      const reopened = moveTask(ctx, 1, 'in_progress', v(1), agent);
      expect(reopened.evidenceRound).toBe(2);
      expect(errorOf(() => finish(1)).code).toBe('GATE_FAILED');
    });

    it('shows the gate in the context an agent gets', () => {
      task('Login', ['login works', 'tests pass']);
      start(1);
      prove(1, [1]);
      const md = getContext(ctx, { taskId: 1 }).markdown;
      expect(md).toContain('1. login works [E-1]');
      expect(md).toContain('2. tests pass [no evidence yet]');
      expect(md).toContain('no evidence for criterion 2: tests pass');
    });
  });

  describe('human review', () => {
    it('reaches done only through a person approving the review', () => {
      task('Payments', ['refunds work'], { requiresReview: true });
      start(1);
      prove(1);
      const err = errorOf(() => finish(1));
      expect(err.code).toBe('REVIEW_REQUIRED');

      expect(finish(1, 'in_review').status).toBe('in_review');
      const [request] = listApprovals(ctx);
      expect(request).toMatchObject({ ref: 'A-1', target: 'T-1', targetType: 'task', action: 'review', status: 'pending', requestedBy: agent });
      expect(getApproval(ctx, 1).target).toMatchObject({ task: { ref: 'T-1' }, gate: { passed: true } });
      expect(errorOf(() => finish(1)).message).toMatch(/waits for a person's review \(A-1\)/);

      expect(approve(ctx, 1, human)).toMatchObject({ status: 'approved', resolvedBy: 'cli:user' });
      expect(getTask(ctx, 1).status).toBe('done');
      expect(() => approve(ctx, 1, { ...human, channel: 'mcp' as 'cli-tty' })).toThrow(/interactive terminal/);
    });

    it('returns a rejected task to work with a new evidence round and a note', () => {
      task('Payments', ['refunds work'], { requiresReview: true });
      start(1);
      prove(1);
      finish(1, 'in_review');
      reject(ctx, 1, 'Partial refunds are missing', human);
      expect(getTask(ctx, 1)).toMatchObject({ status: 'in_progress', evidenceRound: 2 });
      expect(listHandoffs(ctx, { taskId: 1 })[0]?.text).toBe('Review A-1 returned T-1: Partial refunds are missing');
      expect(getTaskDetail(ctx, 1).gate.passed).toBe(false);
    });

    it('withdraws the request when the task goes back to work', () => {
      task('Payments', ['refunds work'], { requiresReview: true });
      start(1);
      prove(1);
      finish(1, 'in_review');
      start(1);
      expect(listApprovals(ctx, ['withdrawn'])).toHaveLength(1);
      expect(() => approve(ctx, 1, human)).toThrow(/already withdrawn/);
      expect(getTask(ctx, 1).status).toBe('in_progress');
    });

    it('re-checks the gate when the person approves', () => {
      task('Payments', ['refunds work'], { requiresReview: true });
      start(1);
      prove(1);
      finish(1, 'in_review');
      addQuestion(ctx, { text: 'Is the provider contract signed?', blocking: true, taskId: 1 }, 'cli:user');
      expect(errorOf(() => approve(ctx, 1, human)).code).toBe('GATE_FAILED');
      expect(getTask(ctx, 1).status).toBe('in_review');
      expect(listApprovals(ctx)).toHaveLength(1);
    });

    it('puts a review the agent asks for in the person\'s queue, and the agent may still finish it', () => {
      task('Not required');
      start(1);
      prove(1);
      expect(finish(1, 'in_review').status).toBe('in_review');
      expect(listApprovals(ctx, ['pending'])).toMatchObject([{ target: 'T-1', action: 'review', requestedBy: agent }]);
      // Not required, so the agent may finish it; the request is withdrawn, not left behind.
      expect(finish(1).status).toBe('done');
      expect(listApprovals(ctx, ['pending'])).toEqual([]);
      expect(listApprovals(ctx, ['withdrawn'])).toMatchObject([{ target: 'T-1' }]);
      // A person approving it is the other way to done.
      task('Second');
      start(2);
      prove(2);
      finish(2, 'in_review');
      const request = listApprovals(ctx, ['pending'])[0]!;
      approve(ctx, Number(request.ref.slice(2)), human);
      expect(getTask(ctx, 2).status).toBe('done');
    });

    it('asks for the reviews that tasks moved to in_review earlier never filed', () => {
      task('Old review');
      start(1);
      prove(1);
      finish(1, 'in_review');
      // What older versions left: in review, no request.
      ctx.conn.sqlite.prepare("DELETE FROM approval_requests").run();
      expect(runDoctor(ctx, { checkSources: false }).checks.find((c) => c.name === 'task reviews')).toMatchObject({
        level: 'warn',
        items: ['T-1 is in review without a pending review request'],
      });
      expect(requestMissingReviews(ctx, 'cli:user')).toEqual(['T-1']);
      expect(listApprovals(ctx, ['pending'])).toMatchObject([{ target: 'T-1', action: 'review', requestedBy: 'cli:user' }]);
      expect(requestMissingReviews(ctx, 'cli:user')).toEqual([]);
      expect(runDoctor(ctx, { checkSources: false }).checks.find((c) => c.name === 'task reviews')).toBeUndefined();
    });

    it('lets anyone require review but only a person waive it', () => {
      task('Docs');
      expect(editTask(ctx, 1, { requiresReview: true }, v(1), agent).requiresReview).toBe(true);
      expect(() => editTask(ctx, 1, { requiresReview: false } as never, v(1), agent)).toThrow(/invalid input/);
      expect(() => waiveTaskReview(ctx, 1, 'trivial', { ...human, code: 'y' })).toThrow(/interactive terminal/);
      expect(waiveTaskReview(ctx, 1, 'Typo fixes only', human).requiresReview).toBe(false);
      expect(() => waiveTaskReview(ctx, 1, 'again', human)).toThrow(/does not require review/);
    });
  });

  describe('phases', () => {
    it('are changed only with a human confirmation and stay contiguous', () => {
      expect(() => addPhase(ctx, { name: 'MVP' }, { ...human, channel: 'mcp' as 'cli-tty' })).toThrow(/interactive terminal/);
      addPhase(ctx, { name: 'MVP' }, human);
      addPhase(ctx, { name: 'Beta' }, human);
      addPhase(ctx, { name: 'Prototype', position: 1 }, human);
      expect(listPhases(ctx).map((p) => `${p.position}:${p.name}`)).toEqual(['1:Prototype', '2:MVP', '3:Beta']);

      const beta = listPhases(ctx).find((p) => p.name === 'Beta')!;
      editPhase(ctx, 2, { position: 1 }, beta.version, human);
      expect(listPhases(ctx).map((p) => p.name)).toEqual(['Beta', 'Prototype', 'MVP']);

      task('In MVP', ['works'], { phaseId: 1 });
      expect(errorOf(() => removePhase(ctx, 1, human)).message).toMatch(/still has tasks \(T-1\)/);
      removePhase(ctx, 3, human);
      expect(listPhases(ctx).map((p) => `${p.position}:${p.name}`)).toEqual(['1:Beta', '2:MVP']);
      expect(errorOf(() => addTask(ctx, { title: 'x', phaseId: 3 }, agent)).code).toBe('NOT_FOUND');
    });

    it('pass their review requirement to tasks, and moving a task out does not remove it', () => {
      addPhase(ctx, { name: 'Release', requiresReview: true }, human);
      addPhase(ctx, { name: 'Later' }, human);
      expect(task('Ship', ['shipped'], { phaseId: 1 }).requiresReview).toBe(true);
      expect(editTask(ctx, 1, { phaseId: 2 }, v(1), agent).requiresReview).toBe(true);

      task('Polish', ['polished'], { phaseId: 2 });
      complete(2);
      task('Tidy', ['tidy'], { phaseId: 2 });
      editPhase(ctx, 2, { requiresReview: true }, listPhases(ctx)[1]!.version, human);
      expect(getTask(ctx, 2).requiresReview).toBe(false); // already done
      expect(getTask(ctx, 3).requiresReview).toBe(true);
      expect(listPhases(ctx)[1]).toMatchObject({ status: 'active', tasks: { done: 1, ready: 2 } });
    });

    it('order the ready tasks in `next`', () => {
      addPhase(ctx, { name: 'Second' }, human);
      addPhase(ctx, { name: 'First', position: 1 }, human);
      task('No phase');
      task('In second', ['x'], { phaseId: 1 });
      task('In first', ['x'], { phaseId: 2 });
      expect(nextWork(ctx).ready.map((t) => t.title)).toEqual(['In first', 'In second', 'No phase']);
    });
  });

  describe('doctor', () => {
    const level = (name: string) => runDoctor(ctx).checks.find((c) => c.name === name)?.level;

    it('passes on a healthy project', () => {
      task('A');
      complete(1);
      const r = runDoctor(ctx);
      expect(r.checks.filter((c) => c.level === 'error')).toEqual([]);
      expect(r.ok).toBe(true);
    });

    it('reports a modified and a deleted journal event', () => {
      task('A');
      ctx.conn.sqlite.prepare("UPDATE events SET payload = '{}' WHERE seq = 2").run();
      const r = runDoctor(ctx);
      expect(r.ok).toBe(false);
      expect(r.checks.find((c) => c.name === 'event journal')).toMatchObject({ level: 'error' });
      ctx.conn.sqlite.prepare('DELETE FROM events WHERE seq = 3').run();
      expect(runDoctor(ctx).checks.find((c) => c.name === 'event journal')?.items.length).toBeGreaterThan(1);
    });

    it('reports approvals and reviews faked by editing the database', () => {
      proposeDecision(ctx, { title: 'Use Postgres', decision: 'server database' }, agent);
      ctx.conn.sqlite.prepare("UPDATE decisions SET lifecycle_status = 'active', verification_status = 'user_approved' WHERE id = 1").run();
      task('Payments', ['refunds'], { requiresReview: true });
      ctx.conn.sqlite.prepare("UPDATE tasks SET status = 'done' WHERE id = 1").run();
      const check = runDoctor(ctx).checks.find((c) => c.name === 'approvals')!;
      expect(check.level).toBe('error');
      expect(check.items).toEqual([
        'D-1 is active/user_approved but no approved request exists',
        'T-1 requires review and is done, but no review was approved',
      ]);
    });

    it('reports cycles and tasks out of line with their gates', () => {
      task('A');
      task('B', ['x'], { dependsOn: [1] });
      ctx.conn.sqlite.prepare("INSERT INTO task_dependencies (project_id, task_id, depends_on_id, created_by, created_at) VALUES (?, 1, 2, 'x', 'now')").run(ctx.projectId);
      expect(level('task dependencies')).toBe('error');

      task('C');
      complete(3);
      ctx.conn.sqlite.prepare("UPDATE tasks SET acceptance_criteria = '[\"new\"]', evidence_round = 2 WHERE id = 3").run();
      expect(level('task state')).toBe('warn');
    });

    it('warns about a missing .projectbrain/.gitignore', () => {
      rmSync(join(root, '.projectbrain', '.gitignore'));
      expect(level('gitignore')).toBe('warn');
      expect(runDoctor(ctx).ok).toBe(true);
    });
  });

  describe('export', () => {
    it('is valid, complete and deterministic apart from the timestamp', () => {
      addPhase(ctx, { name: 'MVP' }, human);
      task('Login', ['works'], { phaseId: 1 });
      task('Logout', ['works'], { dependsOn: [1] });
      complete(1);
      addQuestion(ctx, { text: 'Which provider?' }, agent);
      proposeDecision(ctx, { title: 'Use SQLite', decision: 'local file' }, agent);

      const a = ExportSnapshot.parse(exportSnapshot(ctx));
      const b = ExportSnapshot.parse(exportSnapshot(ctx));
      expect({ ...a, exportedAt: '' }).toEqual({ ...b, exportedAt: '' });
      expect(a.tasks.map((t) => [t.ref, t.phase, t.dependsOn, t.evidence.length])).toEqual([
        ['T-1', 'P-1', [], 1],
        ['T-2', null, ['T-1'], 0],
      ]);
      expect(a.journal.intact).toBe(true);
      expect(a.events).toBeUndefined();
      expect(exportSnapshot(ctx, { includeEvents: true }).events?.length).toBe(a.journal.events);

      const md = renderExportMarkdown(a);
      expect(md).toContain('### P-1 MVP (done)');
      expect(md).toContain('- [x] **T-1** Login');
      expect(md).toContain('A-1');
    });
  });
});
