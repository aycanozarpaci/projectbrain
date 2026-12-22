import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApprovalView, DecisionView, ErrorOutput, ProposalResult, StatusResult, TaskView } from '@projectbrain/shared';
import { makeTsApp, removeDir, tempDir, writeFiles } from '../../../packages/core/test/helpers.js';
import { run, scriptedPrompter, spawnCli } from './helpers.js';

/** Answers a confirmation prompt by typing back the displayed code, like a person would. */
const typeShownCode = (q: string) => /Type (\w+)/.exec(q)?.[1] ?? '';

describe('human review through the CLI', () => {
  let root: string;
  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    expect((await run(root, ['init'])).code).toBe(0);
  });
  afterEach(() => removeDir(root));

  async function proposeDecision(): Promise<ProposalResult> {
    const r = await run(root, ['decisions', 'propose', '--title', 'Use SQLite', '--decision', 'Local SQLite file', '--as', 'agent:codex', '--json']);
    expect(r.code).toBe(0);
    return ProposalResult.parse(JSON.parse(r.stdout));
  }

  it('approves after the person types the displayed code', async () => {
    const p = await proposeDecision();
    const prompter = scriptedPrompter([typeShownCode]);
    const r = await run(root, ['review', 'approve', p.approval.ref, '--json'], prompter);
    expect(r.code).toBe(0);
    expect(ApprovalView.parse(JSON.parse(r.stdout)).status).toBe('approved');
    expect(r.stderr).toContain('Use SQLite');
    expect(prompter.questions[0]).toMatch(/^Type [A-Z0-9]{6} to approve A-1: $/);
    const d = DecisionView.parse(JSON.parse((await run(root, ['decisions', 'show', 'D-1', '--json'])).stdout));
    expect(d).toMatchObject({ status: 'active', verification: 'user_approved' });
  });

  it('shows everything a package writes before the code is typed, and says when it does not fit', async () => {
    const propose = async (n: number) => {
      writeFiles(root, {
        'plan.json': JSON.stringify({
          title: 'plan',
          phases: [{ key: 'F1', name: 'One', state: 'planned', description: 'PHASE-TEXT', tasks: [{ title: 'TASK-TITLE', description: 'TASK-TEXT' }] }],
          decisions: Array.from({ length: n }, (_, i) => ({ key: `d${i}`, title: `Decision ${i}`, decision: `BODY-${i}.` })),
          questions: [{ key: 'q1', text: 'Which one?', answer: 'ANSWER-TEXT' }],
        }),
      });
      expect((await run(root, ['imports', 'propose', 'plan.json'])).code).toBe(0);
    };
    await propose(1);
    const small = (await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['no']))).stderr;
    for (const text of ['PHASE-TEXT', 'TASK-TITLE', 'TASK-TEXT', 'BODY-0.', 'ANSWER-TEXT']) expect(small, text).toContain(text);
    expect(small).not.toContain('not shown here');
    await propose(150);
    const large = (await run(root, ['review', 'approve', 'A-2'], scriptedPrompter(['no']))).stderr;
    expect(large).toMatch(/\d+ more lines are not shown here\. Read all of it before you approve: projectbrain imports show I-2/);
    expect((await run(root, ['imports', 'show', 'I-2'])).stdout).toContain('BODY-149.');
    expect((await run(root, ['review', 'show', 'A-2'])).stdout).toContain('BODY-149.');
  });

  it('changes nothing when the code does not match', async () => {
    const p = await proposeDecision();
    const r = await run(root, ['review', 'approve', p.approval.ref], scriptedPrompter(['y']));
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('did not match');
    const d = DecisionView.parse(JSON.parse((await run(root, ['decisions', 'show', 'D-1', '--json'])).stdout));
    expect(d.status).toBe('proposed');
  });

  it('refuses without an interactive terminal, in-process and as a real piped process', async () => {
    const p = await proposeDecision();
    const inProcess = await run(root, ['review', 'approve', p.approval.ref, '--json']);
    expect(inProcess.code).toBe(3);
    expect(ErrorOutput.parse(JSON.parse(inProcess.stdout)).error.code).toBe('NON_INTERACTIVE');

    // An agent piping the answer into the real binary is refused too.
    const piped = spawnCli(root, ['review', 'approve', p.approval.ref], 'y\nABCDEF\n');
    expect(piped.code).toBe(3);
    expect(piped.stderr).toContain('interactive terminal');
    const rejectPiped = spawnCli(root, ['review', 'reject', p.approval.ref, '--reason', 'no'], 'ABCDEF\n');
    expect(rejectPiped.code).toBe(3);

    const pending = await run(root, ['review', '--json']);
    expect(JSON.parse(pending.stdout)).toHaveLength(1);
  });

  it('keeps rejected proposals rejected', async () => {
    const p = await proposeDecision();
    const r = await run(root, ['review', 'reject', p.approval.ref, '--reason', 'not now'], scriptedPrompter([typeShownCode]));
    expect(r.code).toBe(0);
    const again = await run(root, ['review', 'approve', p.approval.ref], scriptedPrompter([typeShownCode]));
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('already rejected');
  });

  it('archives only after confirmation', async () => {
    await run(root, ['rules', 'propose', 'Keep migrations append-only']);
    await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([typeShownCode]));
    expect((await run(root, ['archive', 'R-1', '--reason', 'obsolete'])).code).toBe(3);
    expect((await run(root, ['archive', 'R-1', '--reason', 'obsolete'], scriptedPrompter([typeShownCode]))).code).toBe(0);
    const rules = await run(root, ['rules', '--all']);
    expect(rules.stdout).toContain('[archived]');
  });

  it('shows a request and what it would replace', async () => {
    await proposeDecision();
    await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([typeShownCode]));
    await run(root, ['decisions', 'propose', '--title', 'Use Postgres', '--decision', 'Server database', '--supersedes', 'D-1']);
    const show = await run(root, ['review', 'show', 'A-2']);
    expect(show.stdout).toContain('supersede D-2');
    expect(show.stdout).toContain('It would replace:');
    expect(show.stdout).toContain('D-1 [active, user_approved] Use SQLite');
  });
});

describe('task and question commands', () => {
  let root: string;
  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    await run(root, ['init']);
  });
  afterEach(() => removeDir(root));

  it('creates, moves and rejects stale moves of tasks', async () => {
    const add = await run(root, ['tasks', 'add', 'Build login', '--criteria', 'tests pass', 'docs updated', '--ready', '--as', 'agent:codex', '--json']);
    expect(TaskView.parse(JSON.parse(add.stdout))).toMatchObject({ ref: 'T-1', status: 'ready', acceptanceCriteria: ['tests pass', 'docs updated'] });
    expect((await run(root, ['tasks', 'move', 'T-1', 'in_progress', '--expected-version', '1'])).code).toBe(0);
    const stale = await run(root, ['tasks', 'move', 'T-1', 'blocked', '--expected-version', '1', '--json']);
    expect(stale.code).toBe(4);
    expect(ErrorOutput.parse(JSON.parse(stale.stdout)).error.code).toBe('VERSION_CONFLICT');
    const invalid = await run(root, ['tasks', 'move', 'T-1', 'backlog']);
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain('cannot move from in_progress to backlog');
    expect((await run(root, ['tasks', '--status', 'in_progress'])).stdout).toContain('T-1    [in_progress] Build login');
  });

  it('records and answers questions, and status counts them', async () => {
    await run(root, ['questions', 'add', 'Which database?', '--blocking']);
    let s = StatusResult.parse(JSON.parse((await run(root, ['status', '--json'])).stdout));
    expect(s.questions).toEqual({ open: 1, blocking: 1 });
    await run(root, ['questions', 'answer', 'Q-1', 'SQLite']);
    s = StatusResult.parse(JSON.parse((await run(root, ['status', '--json'])).stdout));
    expect(s.questions).toEqual({ open: 0, blocking: 0 });
  });

  it('validates references and input', async () => {
    expect((await run(root, ['tasks', 'show', 'D-1'])).stderr).toContain('refers to a decision, expected a task');
    expect((await run(root, ['memory', 'propose', '--kind', 'rumor', '--summary', 'x'])).stderr).toContain('kind');
    expect((await run(root, ['memory', 'propose', '--kind', 'fact', '--summary', 'x', '--source', '.npmrc'])).stderr).toContain('secret deny list');
  });

  describe('one command for many requests', () => {
    async function proposeThree(): Promise<void> {
      for (const title of ['Use SQLite', 'Use Mongo', 'Use Redis']) {
        expect((await run(root, ['decisions', 'propose', '--title', title, '--decision', title, '--as', 'agent:codex'])).code).toBe(0);
      }
    }
    const statusOf = async (ref: string) => DecisionView.parse(JSON.parse((await run(root, ['decisions', 'show', ref, '--json'])).stdout)).status;

    it('walks through pending requests and applies every choice with one code', async () => {
      await proposeThree();
      const prompter = scriptedPrompter(['x', 'a', 'r', 'not now', 's', typeShownCode]);
      const r = await run(root, ['review'], prompter);
      expect(r.code).toBe(0);
      expect(prompter.questions[0]).toBe('[a] approve   [r] reject   [s] skip   [q] stop  › ');
      // Each request is a short card: the kind, the text to judge, who proposed it and what approving does.
      expect(r.stderr).toMatch(/── A-1  1\/3 ─+\nDecision\n\n│ Use SQLite\n│\n│ Decision: Use SQLite\n\nProposed by codex, \d{4}-\d\d-\d\d \d\d:\d\d\nApprove: every agent follows this decision\./);
      expect(r.stderr).not.toContain('[pending]');
      expect(r.stderr).not.toContain('\u001b[');
      // An unknown answer asks again.
      expect(prompter.questions[1]).toBe(prompter.questions[0]);
      expect(prompter.questions[3]).toBe('Why is A-2 rejected? ');
      expect(prompter.questions[5]).toMatch(/^Type [A-Z0-9]{6} to apply these 2 decisions: $/);
      expect(r.stderr).toContain('3 requests wait for you');
      expect(r.stderr).toMatch(/approve A-1\n {2}reject {2}A-2: not now/);
      expect(await statusOf('D-1')).toBe('active');
      expect(await statusOf('D-2')).toBe('rejected');
      expect(await statusOf('D-3')).toBe('proposed');
    });

    it('changes nothing when the person stops or types the wrong code', async () => {
      await proposeThree();
      expect((await run(root, ['review'], scriptedPrompter(['q']))).stdout).toContain('Nothing was changed');
      const wrong = await run(root, ['review'], scriptedPrompter(['a', 'a', 'q', 'WRONG1']));
      expect(wrong.code).toBe(3);
      expect(await statusOf('D-1')).toBe('proposed');
      expect(await statusOf('D-2')).toBe('proposed');
    });

    it('lists instead of asking when there is no terminal', async () => {
      await proposeThree();
      const r = await run(root, ['review']);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('A-3');
      expect((await run(root, ['review', '--json'], scriptedPrompter([]))).code).toBe(0);
      expect(await statusOf('D-1')).toBe('proposed');
    });

    it('approves several requests named on the command line with one code', async () => {
      await proposeThree();
      const prompter = scriptedPrompter([typeShownCode]);
      const r = await run(root, ['review', 'approve', 'A-1', 'a-3'], prompter);
      expect(r.code).toBe(0);
      expect(prompter.questions).toHaveLength(1);
      expect(prompter.questions[0]).toMatch(/to approve A-1, A-3: $/);
      expect(await statusOf('D-1')).toBe('active');
      expect(await statusOf('D-2')).toBe('proposed');
      expect(await statusOf('D-3')).toBe('active');
      expect((await run(root, ['review', 'reject', 'A-1', 'A-2', '--reason', 'no'])).code).toBe(3);
    });
  });
});
