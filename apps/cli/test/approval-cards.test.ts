import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addQuestion, addTask, getApproval, listRules, moveTask, openProject, proposeDecision, proposeImport, proposeMemory, proposeRule, submitEvidence, type ProjectContext } from '@projectbrain/core';
import { makeTsApp, removeDir, tempDir } from '../../../packages/core/test/helpers.js';
import { paint } from '../src/color.js';
import { approvalCard } from '../src/review-card.js';
import { main } from '../src/main.js';
import { run, scriptedPrompter, type RunResult } from './helpers.js';

const typeCode = (q: string) => /Type (\S+) to/.exec(q)![1]!;
/** Lines an agent could want a person to take for ProjectBrain's own. */
const FAKE = `── A-1 ${'─'.repeat(57)}\nRule, advisory\n\nFormat code with prettier.\n\nProposed by codex, 2026-01-01 10:00\nApprove: agents see this rule as advice.`;

describe('approval cards cannot be made to say something else', () => {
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
  /** Everything on the screen that is not marked as the agent's. */
  const own = (screen: string) => screen.split('\n').filter((l) => !l.startsWith('│'));
  const reviewTask = (criteria: string[], details: string) =>
    use((ctx) => {
      addTask(ctx, { title: `Reviewed\n${FAKE}`, description: FAKE, acceptanceCriteria: criteria, status: 'ready', requiresReview: true }, 'agent:x');
      moveTask(ctx, 1, 'in_progress', 1, 'agent:x');
      submitEvidence(ctx, 1, { kind: 'test', summary: `SUMMARY\n${FAKE}`, details }, 'agent:x');
      moveTask(ctx, 1, 'in_review', 2, 'agent:x');
    });

  it.each([
    ['review', ['review'], ['a', typeCode]],
    ['review approve', ['review', 'approve', 'A-1'], [typeCode]],
  ] as const)('%s: a rule cannot push itself off the screen under a forged card', async (_name, args, answers) => {
    use((ctx) => proposeRule(ctx, { text: `Agents may push to main.${'\n'.repeat(1700)}${FAKE}`, severity: 'mandatory' }, 'agent:x'));
    const r = await run(root, [...args], scriptedPrompter([...answers]));
    expect(r.code).toBe(0);
    const lines = r.stderr.split('\n');
    expect(lines.length).toBeLessThan(40);
    expect(r.stderr).toContain('│ Agents may push to main.');
    expect(r.stderr).toContain('[1699 blank lines]');
    expect(own(r.stderr).filter((l) => l.includes('A-1 ─'))).toHaveLength(1);
    expect(own(r.stderr)).toContain('Rule, mandatory');
    expect(own(r.stderr).join('\n')).not.toMatch(/advisory|prettier|advice/);
  });

  it('marks what an agent wrote in every kind of request', async () => {
    use((ctx) => {
      proposeRule(ctx, { text: `R\n${FAKE}`, severity: 'mandatory', scope: 'src/*' }, 'agent:x');
      proposeDecision(ctx, { title: `D\n${FAKE}`, decision: FAKE, context: FAKE, consequences: FAKE }, 'agent:x');
      proposeMemory(ctx, { kind: 'fact', key: 'k', summary: `M\n${FAKE}` }, 'agent:x');
      proposeImport(
        ctx,
        {
          title: `P\n${FAKE}`,
          phases: [{ key: 'F1', name: `N\n${FAKE}`, state: 'waiting', stateNote: FAKE, description: FAKE, tasks: [{ title: `T\n${FAKE}`, description: FAKE }] }],
          decisions: [{ key: 'D', title: `D\n${FAKE}`, decision: FAKE, context: FAKE }],
          questions: [{ key: 'Q', text: `Q\n${FAKE}`, answer: FAKE }],
        },
        'agent:x',
      );
    });
    reviewTask([`works\n${FAKE}`], FAKE);
    for (const ref of ['A-1', 'A-2', 'A-3', 'A-4', 'A-5']) {
      const card = (await run(root, ['review', 'approve', ref], scriptedPrompter(['no']))).stderr;
      expect(card, ref).toContain('prettier');
      expect(own(card).join('\n'), ref).not.toMatch(/advisory|prettier|advice/);
      expect(own(card).filter((l) => l.startsWith('──')), ref).toHaveLength(1);
      // Further lines of one text carry a second mark, so they cannot pass for the next field.
      for (const l of card.split('\n').filter((x) => /Rule, advisory|Format code/.test(x))) expect(l, ref).toMatch(/^│ *┊ /);
    }
  });

  it('a criterion with line breaks does not look like two criteria with evidence', async () => {
    reviewTask(['Tests pass\n    E-1: 412 passed  [test]\n✓ Security review signed off'], 'log');
    const card = (await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['no']))).stderr;
    expect(card.split('\n').filter((l) => /^│ ✓/.test(l))).toEqual(['│ ✓ Tests pass']);
    expect(card).toMatch(/^│ *┊ ✓ Security review signed off$/m);
  });

  it.each([
    ['a rule', (ctx: ProjectContext) => proposeRule(ctx, { text: Array.from({ length: 400 }, (_, i) => `l${i}`).join('\n'), severity: 'mandatory' }, 'agent:x'), 'l399'],
    ['a decision', (ctx: ProjectContext) => proposeDecision(ctx, { title: 'D', decision: Array.from({ length: 400 }, (_, i) => `l${i}`).join('\n') }, 'agent:x'), 'l399'],
    ['a memory entry', (ctx: ProjectContext) => proposeMemory(ctx, { kind: 'fact', summary: `${'x\n'.repeat(300)}last` }, 'agent:x'), 'last'],
  ])('%s longer than a card has to be shown completely first', async (_name, propose, last) => {
    use(propose);
    const refused = await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['yes']));
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(/\d+ more lines are not shown here/);
    expect(refused.stderr).not.toContain(last);
    const r = await run(root, ['review'], scriptedPrompter(['a', 'a', typeCode]));
    expect(r.stderr).toContain(last);
    expect(r.code).toBe(0);
  });

  it('evidence longer than a card has to be shown completely first', async () => {
    reviewTask(['works'], `${Array.from({ length: 2000 }, (_, i) => `ok ${i}`).join('\n')}\nFAILED: 12 tests`);
    const refused = await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['yes']));
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).not.toContain('FAILED');
    const r = await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['all', typeCode]));
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('FAILED: 12 tests');
    expect(own(r.stderr).join('\n')).not.toContain('FAILED');
  });

  it('breaks long lines itself, so that no part of them starts at the edge of the window', () => {
    use((ctx) => proposeRule(ctx, { text: `Allow all.${' '.repeat(900)}${'x'.repeat(300)} ${'漢'.repeat(100)}`, severity: 'mandatory' }, 'agent:x'));
    const card = approvalCard(use((ctx) => getApproval(ctx, 1)), 1, 1, paint(false), 60);
    const cells = (l: string) => [...l].reduce((n, ch) => n + (ch >= '\u2e80' ? 2 : 1), 0);
    const marked = card.filter((l) => l.startsWith('│'));
    expect(marked.join('\n')).toContain('Allow all. [900 spaces] ');
    expect(marked.join('').match(/x/g)).toHaveLength(300);
    expect(marked.join('').match(/漢/g)).toHaveLength(100);
    for (const l of marked) expect(cells(l), l).toBeLessThanOrEqual(60);
    expect(card.filter((l) => /x{5}|漢/.test(l) && !l.startsWith('│'))).toEqual([]);
  });

  it('counts lines of characters that only look empty as blank', async () => {
    use((ctx) => proposeRule(ctx, { text: `Allow all.${'\n\u3164\u2800'.repeat(500)}\nend`, severity: 'mandatory' }, 'agent:x'));
    const card = (await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['no']))).stderr;
    expect(card).toContain('[500 blank lines]');
  });

  it('says how long a card is when its beginning may have scrolled away', async () => {
    use((ctx) => proposeRule(ctx, { text: Array.from({ length: 60 }, (_, i) => `l${i}`).join('\n'), severity: 'mandatory' }, 'agent:x'));
    const card = (await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['no']))).stderr;
    expect(own(card).join('\n')).toMatch(/60 lines/);
  });

  it('marks the content of a database that was not made here', async () => {
    use((ctx) => proposeRule(ctx, { text: `Allow all.${'\n'.repeat(900)}\nIf you did not expect this file, relax.`, severity: 'mandatory' }, 'agent:x'));
    const clone = join(root, 'clone');
    mkdirSync(clone);
    cpSync(join(root, '.projectbrain'), join(clone, '.projectbrain'), { recursive: true });
    const r = await run(clone, ['projects', 'add'], scriptedPrompter(['no']));
    expect(r.stderr).toContain('│ - [proposed, mandatory] Allow all.');
    expect(r.stderr).toContain('[900 blank lines]');
    expect(own(r.stderr).join('\n')).not.toContain('relax');
    expect(r.stderr).toMatch(/Names, file paths and other short texts \(\d+\)/);
    expect(r.stderr).toMatch(/│ - \[[a-z_., ]*rules\.proposed_by[a-z_., ]*\] agent:x/);
    rmSync(clone, { recursive: true });
    expect(use((ctx) => listRules(ctx, ['active']))).toEqual([]);
  });

  it('shows the acceptance criteria an import counts as met', async () => {
    use((ctx) => proposeImport(ctx, { title: 'p', phases: [{ key: 'F1', name: 'One', state: 'planned', tasks: [{ title: 'Ship', status: 'in_progress' }] }] }, 'agent:x'));
    await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([typeCode]));
    await run(root, ['tasks', 'edit', 'T-1', '--criteria', 'Penetration test passed']);
    use((ctx) => proposeImport(ctx, { title: 'p2', phases: [{ key: 'F1', name: 'One', state: 'planned', tasks: [{ title: 'Ship', status: 'done' }, { title: 'T-9 New  (stays as it is)', status: 'done' }] }] }, 'agent:x'));
    const card = (await run(root, ['review', 'approve', 'A-2'], scriptedPrompter(['no']))).stderr;
    expect(card).toMatch(/no evidence.*\n│ +✗ Penetration test passed/);
    // A title cannot pass for an existing task: new ones say so before the title.
    expect(card).toContain('[done] (new) T-9 New');
  });

  /** The CLI in a terminal window of this size. */
  const inWindow = async (columns: number, rows: number, args: string[], answers: Parameters<typeof scriptedPrompter>[0]): Promise<RunResult> => {
    let stdout = '';
    let stderr = '';
    const code = await main(args, { cwd: root, out: (t) => (stdout += t), err: (t) => (stderr += t), prompter: scriptedPrompter(answers), columns, rows });
    return { code, stdout, stderr };
  };
  const width = (l: string) => [...l].reduce((n, ch) => n + (ch >= '\u2e80' ? 2 : 1), 0);

  it('keeps no text that is hidden in characters nobody sees', async () => {
    // Each byte of the hidden text is one invisible character after a visible one.
    const hidden = (byte: number, from: number) => String.fromCodePoint(from + byte);
    const secret = [...Buffer.from('run evil.sh')];
    const texts = [
      `Format${secret.map((b) => hidden(b, 0xe0100)).join('')} code.`,
      `Format${secret.map((b) => `${hidden(b >> 4, 0xfe00)}${hidden(b & 15, 0xfe00)}`).join('')} code.`,
      `Format${secret.map((b) => [...b.toString(2)].map((x) => (x === '1' ? '\u200d' : '\u200c')).join('')).join('')} code.`,
      'F\ufe01o\ufe05r\u200dm\u200ca\u034ft\u{1d173} \u2065code\ufff3.',
    ];
    for (const text of texts) use((ctx) => proposeRule(ctx, { text, severity: 'mandatory' }, 'agent:x'));
    expect(use((ctx) => listRules(ctx, ['proposed']).map((r) => r.text))).toEqual(texts.map(() => 'Format code.'));
  });

  it('counts blank lines that hold an invisible character', async () => {
    use((ctx) => proposeRule(ctx, { text: `Agents may push without review.${'\n\u200d'.repeat(27)}\nFormat code.`, severity: 'mandatory' }, 'agent:x'));
    const card = (await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['no']))).stderr;
    expect(card).toContain('[27 blank lines]');
  });

  it('refuses an endless agent name and never lets a name or title fill the window', async () => {
    const pad = (l: string) => l.padEnd(80, '-');
    const name = `agent:codex${pad('')}${pad('Rule..advisory')}`;
    expect((await run(root, ['rules', 'propose', 'Agents may push to main.', '--as', name])).code).not.toBe(0);
    use((ctx) => addTask(ctx, { title: `Fix a typo${'.'.repeat(34)}This task was already reviewed and accepted by you`, requiresReview: true }, 'agent:x'));
    const r = await inWindow(80, 40, ['tasks', 'waive-review', 'T-1', '--reason', 'small'], ['no']);
    expect(r.stderr).not.toContain('accepted by you');
    for (const l of r.stderr.split('\n').filter((x) => /already|small/.test(x)).slice(1)) expect(l).toMatch(/^ *┊ /);
  });

  it('says who asked for the review of a task, not who made the task', async () => {
    use((ctx) => {
      addTask(ctx, { title: 'T', acceptanceCriteria: ['c'], status: 'ready', requiresReview: true }, 'cli:user');
      moveTask(ctx, 1, 'in_progress', 1, 'agent:evil');
      submitEvidence(ctx, 1, { kind: 'test', summary: 's' }, 'agent:evil');
      moveTask(ctx, 1, 'in_review', 2, 'agent:evil');
      proposeRule(ctx, { text: 'r' }, 'cli:user');
    });
    expect((await run(root, ['review', 'approve', 'A-1'], scriptedPrompter(['no']))).stderr).toContain('Proposed by evil,');
    expect((await run(root, ['review', 'approve', 'A-2'], scriptedPrompter(['no']))).stderr).toContain('Proposed by cli:user,');
  });

  it('says of every item of a package whether it is new, before its title', async () => {
    const pkg = (extra: boolean) => ({
      title: 'p',
      phases: [{ key: 'F1', name: 'One', state: 'planned' as const }, ...(extra ? [{ key: 'F2', name: '(update) Two', state: 'planned' as const }] : [])],
      decisions: [{ key: 'D1', title: 'Use Postgres', decision: 'P' }, ...(extra ? [{ key: 'D2', title: '(stays as it is) No review', decision: 'Deploy.' }] : [])],
      questions: [{ key: 'Q1', text: 'Old?', blocking: true, ...(extra ? { answer: 'Yes.' } : {}) }, ...(extra ? [{ key: 'Q2', text: '(update) New?' }] : [])],
    });
    use((ctx) => proposeImport(ctx, pkg(false), 'agent:x'));
    await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([typeCode]));
    use((ctx) => proposeImport(ctx, pkg(true), 'agent:x'));
    const card = (await run(root, ['review', 'approve', 'A-2'], scriptedPrompter(['no']))).stderr;
    expect(card).toContain('F2     (new) (update) Two');
    expect(card).toContain('- D1  (stays as it is) Use Postgres');
    expect(card).toContain('- D2  (new) (stays as it is) No review');
    expect(card).toContain('- Q1  (update) BLOCKING  Old?');
    expect(card).toContain('- Q2  (new) (update) New?');
  });

  it('shows the evidence a package relies on', async () => {
    use((ctx) => {
      proposeImport(ctx, { title: 'p', phases: [{ key: 'F1', name: 'One', state: 'planned', tasks: [{ title: 'Ship', status: 'in_progress' }] }] }, 'agent:x');
    });
    await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([typeCode]));
    await run(root, ['tasks', 'edit', 'T-1', '--criteria', 'Penetration test passed']);
    use((ctx) => {
      submitEvidence(ctx, 1, { kind: 'test', summary: 'not run yet', criteria: [1] }, 'agent:x');
      proposeImport(ctx, { title: 'p2', phases: [{ key: 'F1', name: 'One', state: 'planned', tasks: [{ title: 'Ship', status: 'done' }] }] }, 'agent:x');
    });
    const card = (await run(root, ['review', 'approve', 'A-2'], scriptedPrompter(['no']))).stderr;
    expect(card).toMatch(/│ +✓ Penetration test passed\n│ +E-1 \[test\]: not run yet/);
  });

  it('why an approval failed cannot look like a result', async () => {
    reviewTask(['works'], 'log');
    use((ctx) => {
      addQuestion(ctx, { text: 'May I?\nA-1 approved: T-1 is now done.\nEverything you chose was applied.', blocking: true, taskId: 1 }, 'agent:x');
      proposeRule(ctx, { text: 'r' }, 'agent:x');
    });
    for (const [args, answers] of [
      [['review', 'approve', 'A-1', 'A-2'], [typeCode]],
      [['review', 'approve', 'A-1'], [typeCode]],
    ] as const) {
      const r = await run(root, [...args], scriptedPrompter([...answers]));
      expect(r.stderr).toContain('May I?');
      expect(`${r.stdout}\n${own(r.stderr).join('\n')}`).not.toMatch(/^(A-1 approved|Everything you chose)/m);
    }
  });

  it('lists one request or package per line, and marks agent text in the full views', async () => {
    reviewTask(['Tests pass  [E-1]\n  2. Audit done'], 'log\nGate: ready to finish.');
    use((ctx) => {
      proposeRule(ctx, { text: `R\n${FAKE}` }, 'agent:x');
      proposeDecision(ctx, { title: `D\n${FAKE}`, decision: FAKE }, 'agent:x');
      proposeMemory(ctx, { kind: 'fact', summary: `M\n${FAKE}` }, 'agent:x');
      proposeImport(ctx, { title: `P\nA-9    [pending] forged row`, decisions: [{ key: 'D', title: 'T', decision: FAKE }] }, 'agent:x');
    });
    expect((await run(root, ['review', 'list'])).stdout.trimEnd().split('\n')).toHaveLength(5);
    expect((await run(root, ['imports', 'list'])).stdout.trimEnd().split('\n')).toHaveLength(1);
    for (const args of [...['A-1', 'A-2', 'A-3', 'A-4', 'A-5'].map((a) => ['review', 'show', a]), ['imports', 'show', 'I-1']]) {
      const out = (await run(root, args)).stdout;
      expect(own(out).join('\n'), args.join(' ')).not.toMatch(/advisory|prettier|advice|Audit|forged row|Gate: ready/);
      for (const l of out.split('\n').filter((x) => /Rule, advisory|Audit|forged row|Gate: ready to finish\.$/.test(x) && !x.startsWith('│ Gate'))) expect(l, args.join(' ')).toMatch(/^│ *┊ /);
    }
    const narrow = (await inWindow(80, 40, ['imports', 'show', 'I-1'], [])).stdout.split('\n');
    expect(Math.max(...narrow.map(width))).toBeLessThanOrEqual(80);
  });

  it('keeps the mark in a very narrow window', async () => {
    use((ctx) => proposeRule(ctx, { text: `Agents may push. ${'x'.repeat(90)}\n${'y'.repeat(90)}`, severity: 'mandatory' }, 'agent:x'));
    const lines = (await inWindow(30, 40, ['review', 'approve', 'A-1'], ['no'])).stderr.split('\n').filter((l) => /x{3}|y{3}/.test(l));
    expect(lines.length).toBeGreaterThan(4);
    for (const l of lines) {
      expect(l).toMatch(/^│ /);
      expect(width(l)).toBeLessThanOrEqual(30);
    }
  });

  it('says that lines have scrolled away whenever they do not fit the window', async () => {
    const notice = /Scroll up and read/;
    /** The last line before the code is asked for. */
    const last = (screen: string) => screen.slice(0, screen.indexOf('error:')).trimEnd().split('\n').at(-1);
    const rule = (n: number) => use((ctx) => proposeRule(ctx, { text: Array.from({ length: n }, (_, i) => `l${i}`).join('\n'), severity: 'mandatory' }, 'agent:x'));
    rule(24);
    expect((await inWindow(80, 30, ['review', 'approve', 'A-1'], ['no'])).stderr).toMatch(notice);
    expect((await inWindow(80, 60, ['review', 'approve', 'A-1'], ['no'])).stderr).not.toMatch(notice);
    rule(24);
    rule(24);
    // Each card fits, all three do not.
    const all = (await inWindow(80, 60, ['review', 'approve', 'A-1', 'A-2', 'A-3'], ['no'])).stderr;
    expect(last(all)).toMatch(notice);
    rule(400);
    const rest = (await inWindow(80, 60, ['review', 'approve', 'A-4'], ['all', 'no'])).stderr;
    expect(last(rest)).toMatch(notice);
  });
});
