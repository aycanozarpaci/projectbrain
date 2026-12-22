import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addTask, editTask, getImport, getTaskDetail, listApprovals, listTasks, moveTask, openProject, proposeImport, proposeMemory, proposeRule, submitEvidence, type ProjectContext } from '@projectbrain/core';
import { makeTsApp, removeDir, tempDir } from '../../../packages/core/test/helpers.js';
import { run, scriptedPrompter } from './helpers.js';

const typeCode = (q: string) => /Type (\S+) to/.exec(q)![1]!;
type Status = 'ready' | 'in_progress' | 'done';

describe('what a person approves in the terminal', () => {
  let root: string;
  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    await run(root, ['init']);
  });
  afterEach(() => removeDir(root));

  const use = <T>(fn: (ctx: ProjectContext) => T): T => {
    const ctx = openProject(root);
    try {
      return fn(ctx);
    } finally {
      ctx.close();
    }
  };
  const plan = (status: Status, title = 'plan') => ({ title, phases: [{ key: 'F1', name: 'One', state: 'planned', tasks: [{ title: 'Ship', status }] }] });
  /** Imports a task, then proposes a second package that reports it in progress. */
  const second = async () => {
    use((ctx) => proposeImport(ctx, plan('ready'), 'agent:x'));
    expect((await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([typeCode]))).code).toBe(0);
    use((ctx) => proposeImport(ctx, plan('in_progress', 'second'), 'agent:x'));
  };
  /** Something else moves the task while the person reads. */
  const block = () => use((ctx) => moveTask(ctx, 1, 'blocked', listTasks(ctx)[0]!.version, 'agent:x'));
  const statusOf = (ref: string) => use((ctx) => listApprovals(ctx, ['pending', 'approved', 'rejected']).find((a) => a.ref === ref)!.status);
  const reviewTask = (details = 'DETAILS-1\nDETAILS-2') =>
    use((ctx) => {
      addTask(ctx, { title: 'Reviewed', acceptanceCriteria: ['works'], status: 'ready', requiresReview: true }, 'agent:x');
      moveTask(ctx, 1, 'in_progress', 1, 'agent:x');
      submitEvidence(ctx, 1, { kind: 'test', summary: 'SUMMARY', details }, 'agent:x');
      moveTask(ctx, 1, 'in_review', 2, 'agent:x');
    });

  it('K9: review approve shows the request again and asks for a new code when it changed meanwhile', async () => {
    await second();
    const codes: string[] = [];
    const prompter = scriptedPrompter([
      (q) => {
        block();
        codes.push(typeCode(q));
        return codes[0]!;
      },
      (q) => {
        expect(statusOf('A-2')).toBe('pending');
        codes.push(typeCode(q));
        return codes[1]!;
      },
    ]);
    const r = await run(root, ['review', 'approve', 'A-2'], prompter);
    expect(prompter.questions).toHaveLength(2);
    expect(codes[0]).not.toBe(codes[1]);
    expect(r.stderr).toContain('[ready -> in_progress] T-1 Ship');
    expect(r.stderr).toContain('changed since it was shown');
    expect(r.stderr).toContain('[blocked -> in_progress] T-1 Ship');
    expect(r.code).toBe(0);
    expect(statusOf('A-2')).toBe('approved');
  });

  it('K9: the second screen can be turned down, and nothing is written', async () => {
    await second();
    const r = await run(root, ['review', 'approve', 'A-2'], scriptedPrompter([(q) => (block(), typeCode(q)), 'no']));
    expect(r.code).not.toBe(0);
    expect(statusOf('A-2')).toBe('pending');
    expect(use((ctx) => listTasks(ctx)[0]!.status)).toBe('blocked');
  });

  it('K9: review walks through a changed request again, after deciding the others', async () => {
    await second();
    use((ctx) => proposeRule(ctx, { text: 'Lint first', severity: 'advisory' }, 'agent:x'));
    const prompter = scriptedPrompter(['a', 'a', (q) => (block(), typeCode(q)), 's']);
    const r = await run(root, ['review'], prompter);
    expect(r.stderr).toContain('[blocked -> in_progress] T-1 Ship');
    expect([statusOf('A-2'), statusOf('A-3')]).toEqual(['pending', 'approved']);
  });

  it('K9: several requests in one command each stand for what was shown', async () => {
    await second();
    use((ctx) => proposeRule(ctx, { text: 'Lint first', severity: 'advisory' }, 'agent:x'));
    const r = await run(root, ['review', 'approve', 'A-2', 'A-3', '--json'], scriptedPrompter([(q) => (block(), typeCode(q)), typeCode]));
    expect(r.code).toBe(0);
    expect((JSON.parse(r.stdout) as { resolved: Array<{ ref: string }>; failed: string[] })).toMatchObject({ resolved: [{ ref: 'A-3' }, { ref: 'A-2' }], failed: [] });
  });

  it('K9: a task whose title changed in review is shown again', async () => {
    reviewTask();
    const rename = () => use((ctx) => editTask(ctx, 1, { title: 'Something else' }, getTaskDetail(ctx, 1).task.version, 'agent:x'));
    const r = await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([(q) => (rename(), typeCode(q)), 'no']));
    expect(r.stderr).toContain('Something else');
    expect(statusOf('A-1')).toBe('pending');
  });

  it('K10: shows the details of the evidence, in the card and in review show', async () => {
    reviewTask();
    const card = await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['no']));
    const show = await run(root, ['review', 'show', 'A-1']);
    for (const text of [card.stderr, show.stdout]) for (const part of ['SUMMARY', 'DETAILS-1', 'DETAILS-2']) expect(text).toContain(part);
  });

  it('K10: shows the kind and key of a memory entry, and the phase of imported decisions and questions', async () => {
    use((ctx) => {
      proposeMemory(ctx, { kind: 'fact', summary: 'MEMORY-TEXT', key: 'memory.key' }, 'agent:x');
      proposeImport(
        ctx,
        { title: 'p', phases: [{ key: 'F9', name: 'Nine', state: 'planned' }], decisions: [{ key: 'd1', title: 'T', decision: 'D', phase: 'F9' }], questions: [{ key: 'q1', text: 'Q?', phase: 'F9' }] },
        'agent:x',
      );
    });
    const memory = (await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['no']))).stderr;
    expect(memory).toContain('memory.key');
    expect(memory).toContain('fact');
    const pack = (await run(root, ['review', 'approve', 'A-2'], scriptedPrompter(['no']))).stderr;
    expect(pack.match(/Phase: F9/g)).toHaveLength(2);
  });

  it('K10: says that a text is removed', async () => {
    use((ctx) => proposeImport(ctx, { title: 'p', phases: [{ key: 'F1', name: 'One', state: 'planned', description: 'OLD-TEXT', stateNote: 'OLD-NOTE' }] }, 'agent:x'));
    await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([typeCode]));
    use((ctx) => proposeImport(ctx, { title: 'p', phases: [{ key: 'F1', name: 'One', state: 'planned' }] }, 'agent:x'));
    const card = (await run(root, ['review', 'approve', 'A-2'], scriptedPrompter(['no']))).stderr;
    expect(card).toContain('Description removed: OLD-TEXT');
    expect(card).toContain('Note removed: OLD-NOTE');
  });

  describe('K10: a request too long for one card', () => {
    beforeEach(() => {
      use((ctx) => proposeImport(ctx, { title: 'big', decisions: Array.from({ length: 150 }, (_, i) => ({ key: `d${i}`, title: `Decision ${i}`, decision: `BODY-${i}.` })) }, 'agent:x'));
    });

    it('is approved only after all of it was shown', async () => {
      const prompter = scriptedPrompter([
        (q) => {
          expect(q).not.toMatch(/Type \S{6} to/);
          return 'all';
        },
        typeCode,
      ]);
      const r = await run(root, ['review', 'approve', 'A-1'], prompter);
      expect(r.stderr).toContain('BODY-149.');
      expect(r.code).toBe(0);
      expect(statusOf('A-1')).toBe('approved');
    });

    it('stays pending when the person does not look at the rest', async () => {
      const prompter = scriptedPrompter(['']);
      const r = await run(root, ['review', 'approve', 'A-1'], prompter);
      expect(prompter.questions).toHaveLength(1);
      expect(r.code).not.toBe(0);
      expect(statusOf('A-1')).toBe('pending');
    });

    it('is shown completely in the walk before "approve" counts', async () => {
      const prompter = scriptedPrompter(['a', 's']);
      const r = await run(root, ['review'], prompter);
      expect(r.stderr).toContain('BODY-149.');
      expect(statusOf('A-1')).toBe('pending');
      const again = await run(root, ['review'], scriptedPrompter(['a', 'a', typeCode]));
      expect(again.code).toBe(0);
      expect(statusOf('A-1')).toBe('approved');
    });
  });

  it('K8: imports show gives the real statuses after applying', async () => {
    use((ctx) => proposeImport(ctx, plan('ready'), 'agent:x'));
    await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([typeCode]));
    use((ctx) => {
      editTask(ctx, 1, { requiresReview: true }, 1, 'agent:x');
      proposeImport(ctx, plan('done', 'second'), 'agent:x');
    });
    await run(root, ['review', 'approve', 'A-2'], scriptedPrompter([typeCode]));
    expect(use((ctx) => getImport(ctx, 2).phases[0]!.items[0]!.to)).toBe('ready');
    expect((await run(root, ['imports', 'show', 'I-2'])).stdout).toContain('[ready] T-1 Ship');
    block();
    expect((await run(root, ['imports', 'show', 'I-2'])).stdout).toContain('now blocked');
  });
});
