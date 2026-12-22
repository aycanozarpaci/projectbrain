import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyJournal } from '@projectbrain/db';
import type { ImportPackageInput } from '@projectbrain/shared';
import { editPhase, reject, type HumanConfirmation } from '../src/trusted/index.js';
import { approve } from './approve.js';
import { getImport, listImports, phaseItems, proposeImport, proposeImportFile, proposePhase, untrackedPhaseFiles } from '../src/imports.js';
import { DECISIONS_BUDGET_SHARE, estimateTokens, getBriefContext, getContext, unlinkedPhaseTasks } from '../src/context-engine.js';
import { addHandoff } from '../src/handoff.js';
import { getApproval, listApprovals, listDecisions } from '../src/queries.js';
import { listPhases } from '../src/phases.js';
import { addTask, editTask, listTasks, getTaskDetail, moveTask } from '../src/tasks.js';
import { addQuestion, listQuestions } from '../src/questions.js';
import { getStatus, initProject } from '../src/project-service.js';
import { runDoctor } from '../src/doctor.js';
import type { ProjectContext } from '../src/context.js';
import { CANARY, makeTsApp, removeDir, tempDir, writeFiles } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };
const approvalId = (ref: string) => Number(ref.slice(2));

/** A plan as an existing project keeps it: one file per phase. */
function plan(): ImportPackageInput {
  return {
    title: 'docs/phases',
    phases: [
      {
        key: 'F01',
        name: 'Login hardening',
        state: 'done',
        description: 'Result: sessions rotate.',
        source: 'docs/phases/F01.md',
        tasks: [{ title: 'Rotate session ids', status: 'done' }, { title: 'Rate-limit logins', status: 'done' }],
      },
      {
        key: 'F02',
        name: 'Nightly risk scan',
        state: 'waiting',
        stateNote: 'decision of a team mate',
        source: 'docs/phases/F02.md',
        tasks: [{ title: 'Measure the ERP query', status: 'backlog' }],
      },
    ],
    decisions: [{ key: 'F01/d1', title: 'Sessions expire after 8 hours', decision: 'Idle sessions end after 8 hours.', phase: 'F01', source: 'docs/phases/F01.md' }],
    questions: [
      { key: 'F02/q1', text: 'Scan only compliance files, or every ERP account?', phase: 'F02', source: 'docs/phases/F02.md' },
      { key: 'F01/q1', text: 'Should admins have 2FA?', answer: 'Yes, mandatory.', phase: 'F01' },
    ],
  };
}

describe('importing an existing plan', () => {
  let root: string;
  let ctx: ProjectContext;
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    writeFiles(root, { 'docs/phases/F01.md': '# F01\n\nDone.\n', 'docs/phases/F02.md': '# F02\n\nWaiting.\n' });
    ctx = initProject(root).ctx;
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });

  it('writes nothing until a person approves the package', () => {
    const r = proposeImport(ctx, plan(), 'agent:claude');
    expect(r.target).toBe('I-1');
    expect(r.counts).toEqual({ phases: 2, tasks: 3, decisions: 1, questions: 2 });
    expect(r.existing).toEqual({ phases: 0, tasks: 0, decisions: 0, questions: 0 });
    expect(r.approval).toMatchObject({ targetType: 'import', status: 'pending', requestedBy: 'agent:claude' });
    expect(r.approval.summary).toContain('2 phases, 3 tasks, 1 decisions, 2 questions');
    expect(listPhases(ctx)).toEqual([]);
    expect(listTasks(ctx)).toEqual([]);
    expect(listDecisions(ctx, 'all')).toEqual([]);
    expect(listQuestions(ctx, { includeClosed: true })).toEqual([]);
    const shown = getApproval(ctx, approvalId(r.approval.ref)).target;
    expect(shown).toMatchObject({ ref: 'I-1', status: 'proposed', sources: ['docs/phases/F01.md', 'docs/phases/F02.md'] });
  });

  it('writes phases with their state, tasks, decisions and questions in one go when approved', () => {
    const r = proposeImport(ctx, plan(), 'agent:claude');
    approve(ctx, approvalId(r.approval.ref), human);

    const phases = listPhases(ctx);
    expect(phases.map((p) => [p.key, p.status, p.stateNote, p.source])).toEqual([
      ['F01', 'done', null, 'docs/phases/F01.md'],
      ['F02', 'waiting', 'decision of a team mate', 'docs/phases/F02.md'],
    ]);
    expect(phases[0]!.tasks.done).toBe(2);
    expect(phases[1]!.tasks.backlog).toBe(1);
    // Done tasks carry the plan file as their evidence, and the import was proposed by the agent.
    const done = getTaskDetail(ctx, 1);
    expect(done.task).toMatchObject({ status: 'done', createdBy: 'agent:claude', phase: phases[0]!.ref });
    expect(done.evidence[0]).toMatchObject({ kind: 'files', summary: 'Done according to docs/phases/F01.md' });
    // The decision is active: the person approved it with the package.
    expect(listDecisions(ctx)).toEqual([expect.objectContaining({ title: 'Sessions expire after 8 hours', status: 'active', verification: 'user_approved' })]);
    const qs = listQuestions(ctx, { includeClosed: true });
    expect(qs.map((q) => [q.status, q.answer])).toEqual([
      ['open', null],
      ['answered', 'Yes, mandatory.'],
    ]);
    expect(phaseItems(ctx, 'F01')).toEqual({ decisions: [1], questions: [2] });
    expect(getImport(ctx, 1)).toMatchObject({ status: 'applied' });
    expect(listApprovals(ctx)).toEqual([]);
    // doctor accepts decisions approved through a package, and the journal stays intact.
    const doc = runDoctor(ctx, { checkSources: false });
    expect(doc.checks.filter((c) => c.level === 'error')).toEqual([]);
    expect(verifyJournal(ctx.db, ctx.projectId).ok).toBe(true);
  });

  it('updates instead of duplicating when the same plan is imported again', () => {
    approve(ctx, approvalId(proposeImport(ctx, plan(), 'agent:claude').approval.ref), human);
    const next = plan();
    next.phases![1]!.state = 'done';
    next.phases![1]!.stateNote = undefined;
    next.phases![1]!.tasks = [{ title: 'Measure the ERP query', status: 'done' }, { title: 'Nightly job', status: 'done' }];
    next.questions![0]!.answer = 'Only compliance files.';
    const again = proposeImport(ctx, next, 'agent:codex');
    expect(again.existing).toEqual({ phases: 2, tasks: 3, decisions: 1, questions: 2 });
    approve(ctx, approvalId(again.approval.ref), human);

    expect(listPhases(ctx).map((p) => [p.key, p.status])).toEqual([
      ['F01', 'done'],
      ['F02', 'done'],
    ]);
    expect(listTasks(ctx)).toHaveLength(4);
    expect(listTasks(ctx).every((t) => t.status === 'done')).toBe(true);
    expect(listDecisions(ctx, 'all')).toHaveLength(1);
    expect(listQuestions(ctx, { includeClosed: true }).map((q) => q.status)).toEqual(['answered', 'answered']);
    expect(listImports(ctx).map((i) => i.status)).toEqual(['applied', 'applied']);
  });

  it('writes nothing when the package is rejected, and the rejection is final', () => {
    const r = proposeImport(ctx, plan(), 'agent:claude');
    reject(ctx, approvalId(r.approval.ref), 'not now', human);
    expect(getImport(ctx, 1).status).toBe('rejected');
    expect(listPhases(ctx)).toEqual([]);
    expect(listTasks(ctx)).toEqual([]);
    expect(() => approve(ctx, approvalId(r.approval.ref), human)).toThrow(/already rejected/);
  });

  it('marks an imported phase when its plan file changes', () => {
    approve(ctx, approvalId(proposeImport(ctx, plan(), 'agent:claude').approval.ref), human);
    expect(listPhases(ctx).map((p) => p.sourceChanged)).toEqual([false, false]);
    writeFileSync(join(root, 'docs/phases/F02.md'), '# F02\n\nDecided.\n');
    getStatus(ctx);
    expect(listPhases(ctx).map((p) => p.sourceChanged)).toEqual([false, true]);
  });

  it('refuses packages that cite secrets, files outside the repository or unknown phases', () => {
    const secret = plan();
    secret.phases![0]!.source = '.env';
    expect(() => proposeImport(ctx, secret, 'agent:claude')).toThrow(/secret deny list/);
    const outside = plan();
    outside.phases![0]!.source = '../elsewhere.md';
    expect(() => proposeImport(ctx, outside, 'agent:claude')).toThrow(/outside the repository/);
    const orphan = plan();
    orphan.decisions![0]!.phase = 'F99';
    expect(() => proposeImport(ctx, orphan, 'agent:claude')).toThrow(/no phase "F99"/);
    const dup = plan();
    dup.phases![1]!.key = 'F01';
    expect(() => proposeImport(ctx, dup, 'agent:claude')).toThrow(/duplicate key "F01"/);
    expect(() => proposeImport(ctx, { title: 'empty' }, 'agent:claude')).toThrow(/the package is empty/);
    expect(listApprovals(ctx)).toEqual([]);
  });

  it('reads a package file from the repository, never from a secret file', () => {
    writeFiles(root, { '.projectbrain/imports/plan.json': JSON.stringify(plan()) });
    expect(proposeImportFile(ctx, '.projectbrain/imports/plan.json', 'agent:claude').target).toBe('I-1');
    expect(() => proposeImportFile(ctx, '.env', 'agent:claude')).toThrow(/secret deny list/);
    writeFiles(root, { 'bad.json': '{ nope' });
    expect(() => proposeImportFile(ctx, 'bad.json', 'agent:claude')).toThrow(/not valid JSON/);
    expect(JSON.stringify(listImports(ctx))).not.toContain(CANARY);
  });

  it('only lets a person apply a package', () => {
    const r = proposeImport(ctx, plan(), 'agent:claude');
    expect(() => approve(ctx, approvalId(r.approval.ref), { channel: 'cli-tty', code: '', actor: 'agent:claude' })).toThrow(/human confirmation/);
    expect(listPhases(ctx)).toEqual([]);
  });
});

describe('agents reporting phases after the import', () => {
  let root: string;
  let ctx: ProjectContext;
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    writeFiles(root, { 'docs/phases/F01.md': '# F01\n\nDone.\n', 'docs/phases/F02.md': '# F02\n\nWaiting.\n', 'docs/phases/README.md': '# Phases\n' });
    ctx = initProject(root).ctx;
    approve(ctx, approvalId(proposeImport(ctx, plan(), 'agent:claude').approval.ref), human);
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });

  it('changes a known phase only after approval, keeping what the report leaves out', () => {
    const r = proposePhase(ctx, { key: 'F02', state: 'done' }, 'agent:codex');
    expect(r.counts).toEqual({ phases: 1, tasks: 0, decisions: 0, questions: 0 });
    expect(r.existing.phases).toBe(1);
    expect(getImport(ctx, Number(r.target.slice(2))).title).toBe('Phase F02 Nightly risk scan: done');
    expect(listPhases(ctx).find((p) => p.key === 'F02')!.status).toBe('waiting');

    approve(ctx, approvalId(r.approval.ref), human);
    const f02 = listPhases(ctx).find((p) => p.key === 'F02')!;
    expect(f02).toMatchObject({ name: 'Nightly risk scan', status: 'done', stateNote: null, source: 'docs/phases/F02.md' });
    expect(listPhases(ctx)).toHaveLength(2);
    // The imported task stays; the report did not list it.
    expect(f02.tasks.backlog).toBe(1);
  });

  it('adds a new phase with its file and tasks, and needs a name for it', () => {
    writeFiles(root, { 'docs/phases/F03-reconciliation.md': '# F03\n' });
    expect(() => proposePhase(ctx, { key: 'F03', state: 'in_progress' }, 'agent:codex')).toThrow(/give it a name/);
    const r = proposePhase(
      ctx,
      { key: 'F03', name: 'Reconciliation', state: 'in_progress', source: 'docs/phases/F03-reconciliation.md', tasks: [{ title: 'Wizard', status: 'in_progress' }] },
      'agent:codex',
    );
    expect(r.existing.phases).toBe(0);
    approve(ctx, approvalId(r.approval.ref), human);
    const f03 = listPhases(ctx).find((p) => p.key === 'F03')!;
    expect(f03).toMatchObject({ name: 'Reconciliation', status: 'active', source: 'docs/phases/F03-reconciliation.md' });
    expect(f03.tasks.in_progress).toBe(1);
  });

  it('finds phase files next to the imported ones that ProjectBrain does not know', () => {
    expect(untrackedPhaseFiles(ctx)).toEqual([]);
    writeFiles(root, { 'docs/phases/F10-later.md': '# F10\n', 'docs/phases/F3.md': '# F3\n', 'docs/phases/notes.md': 'x\n', 'docs/phases/F01-copy.txt': 'x\n', 'docs/other/F99.md': '# F99\n' });
    // F3 is new (F03 is not known yet); README, notes, a .txt file and other folders are left out.
    expect(untrackedPhaseFiles(ctx)).toEqual([
      { key: 'F3', path: 'docs/phases/F3.md' },
      { key: 'F10', path: 'docs/phases/F10-later.md' },
    ]);
    const brief = getBriefContext(ctx);
    expect(brief).toContain('This project\'s plan is kept as 2 phases in ProjectBrain');
    expect(brief).toContain('pb_request_approval type "phase"');
    expect(brief).toContain('Phase files not in ProjectBrain yet: docs/phases/F3.md, docs/phases/F10-later.md.');
    expect(brief).toContain('pb_question');

    approve(ctx, approvalId(proposePhase(ctx, { key: 'F10', name: 'Later', state: 'planned', source: 'docs/phases/F10-later.md' }, 'agent:codex').approval.ref), human);
    expect(untrackedPhaseFiles(ctx)).toEqual([{ key: 'F3', path: 'docs/phases/F3.md' }]);
  });
});

describe('context for a project with a large imported plan', () => {
  let root: string;
  let ctx: ProjectContext;
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    writeFiles(root, { 'docs/phases/F01.md': '# F01\n', 'docs/phases/F02.md': '# F02\n' });
    ctx = initProject(root).ctx;
    const big = plan();
    const long = 'The reasoning behind this choice is written out at some length here. '.repeat(3);
    big.decisions = [
      ...Array.from({ length: 150 }, (_, i) => ({ key: `F01/d${i}`, title: `F01 choice ${i}`, decision: long, phase: 'F01' })),
      ...Array.from({ length: 3 }, (_, i) => ({ key: `F02/d${i}`, title: `F02 choice ${i}`, decision: long, phase: 'F02' })),
    ];
    approve(ctx, approvalId(proposeImport(ctx, big, 'agent:claude').approval.ref), human);
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });

  it('keeps blockers, handoff notes and memory, puts the task\'s phase decisions first and points to the rest', () => {
    const task = listTasks(ctx).find((t) => t.title === 'Measure the ERP query')!;
    const taskId = Number(task.ref.slice(2));
    addQuestion(ctx, { text: 'Which ERP database do we scan?', blocking: true, taskId }, 'agent:codex');
    addHandoff(ctx, { text: 'Query plan captured, index missing', taskId }, 'agent:claude-code');

    const r = getContext(ctx, { taskId });
    expect(r.markdown).toContain('Which ERP database do we scan?');
    expect(r.markdown).toContain('Query plan captured, index missing');
    const decisions = r.sections.find((s) => s.name === 'decisions')!;
    expect(decisions.items.slice(0, 3).map((i) => i.text.match(/F0\d choice \d+/)?.[0])).toEqual(['F02 choice 0', 'F02 choice 1', 'F02 choice 2']);
    expect(decisions.omitted).toBeGreaterThan(0);
    const used = decisions.items.reduce((n, i) => n + estimateTokens(i.text) + 2, 0);
    expect(used).toBeLessThanOrEqual(r.tokens.budget * DECISIONS_BUDGET_SHARE);
    expect(r.markdown).toContain(`${decisions.omitted} more approved decisions left out to fit the budget; search them with pb_memory action "search", types ["decision"]`);
    // With decisions held to their share, the stack line and memory still get room.
    expect(r.sections.map((s) => s.name)).toEqual(expect.arrayContaining(['memory', 'stack']));
    expect(r.savings.sourcePaths).toContain('package.json');
  });
});

describe('tasks made before the import', () => {
  let root: string;
  let ctx: ProjectContext;
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    writeFiles(root, { 'docs/phases/F01.md': '# F01\n', 'docs/phases/F02.md': '# F02\n' });
    ctx = initProject(root).ctx;
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });

  it('are pointed out in the brief when their title names an imported phase', () => {
    addTask(ctx, { title: 'F02 – Nightly risk scan, measured first' }, 'agent:claude-code');
    addTask(ctx, { title: 'Fix the CLAUDE.md conflicts' }, 'agent:claude-code');
    addTask(ctx, { title: 'F021 is not F02' }, 'agent:claude-code');
    expect(unlinkedPhaseTasks(ctx)).toEqual([]);
    approve(ctx, approvalId(proposeImport(ctx, plan(), 'agent:claude').approval.ref), human);
    const f02 = listPhases(ctx).find((p) => p.key === 'F02')!;
    expect(unlinkedPhaseTasks(ctx)).toEqual([{ task: 'T-1', phase: f02.ref, key: 'F02' }]);
    expect(getBriefContext(ctx)).toContain(`Tasks named after a phase but not linked to it: T-1 -> ${f02.ref} (F02). If that is right, link each with pb_task update phase_id.`);
  });
});


describe('packages and the completion gates', () => {
  let root: string;
  let ctx: ProjectContext;
  const apply = (input: Parameters<typeof proposePhase>[1]) => approve(ctx, approvalId(proposePhase(ctx, input, 'agent:codex').approval.ref), human);
  const taskOf = (ref: string) => Number(ref.slice(2));
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    writeFiles(root, { 'docs/phases/F01.md': '# F01\n', 'docs/phases/F02.md': '# F02\n' });
    ctx = initProject(root).ctx;
    approve(ctx, approvalId(proposeImport(ctx, plan(), 'agent:claude').approval.ref), human);
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });
  const requireReview = () => {
    const phase = listPhases(ctx).find((p) => p.key === 'F02')!;
    editPhase(ctx, Number(phase.ref.slice(2)), { requiresReview: true }, phase.version, human);
  };

  it('keeps the status of a known task whose status is left out; a new one starts in the backlog', () => {
    apply({ key: 'F01', state: 'done', tasks: [{ title: 'Rotate session ids' }, { title: 'New one' }] });
    expect(listTasks(ctx).map((t) => [t.title, t.status])).toEqual([
      ['Rotate session ids', 'done'],
      ['Rate-limit logins', 'done'],
      ['Measure the ERP query', 'backlog'],
      ['New one', 'backlog'],
    ]);
  });

  it('gives new tasks the review requirement of their phase and never completes them', () => {
    requireReview();
    const r = proposePhase(ctx, { key: 'F02', state: 'done', tasks: [{ title: 'Nightly job', status: 'done' }] }, 'agent:codex');
    // The person sees the same outcome before approving.
    expect(getImport(ctx, Number(r.target.slice(2))).phases[0]).toMatchObject({ done: 0, items: [{ title: 'Nightly job', from: null, to: 'in_progress', unmet: [expect.stringContaining('no acceptance criteria')] }] });
    approve(ctx, approvalId(r.approval.ref), human);
    const task = listTasks(ctx).find((t) => t.title === 'Nightly job')!;
    expect(task).toMatchObject({ status: 'in_progress', requiresReview: true });
    expect(() => moveTask(ctx, taskOf(task.ref), 'done', task.version, 'agent:codex')).toThrow(/requires a person's review/);
  });

  it('sends a task that requires review to the review queue instead of done', () => {
    let task = listTasks(ctx).find((t) => t.title === 'Measure the ERP query')!;
    task = editTask(ctx, taskOf(task.ref), { requiresReview: true }, task.version, 'agent:codex');
    // Without criteria there is nothing to review against: it keeps its status.
    apply({ key: 'F02', state: 'in_progress', tasks: [{ title: task.title, status: 'done' }] });
    expect(getTaskDetail(ctx, taskOf(task.ref)).task.status).toBe('backlog');
    expect(listApprovals(ctx)).toEqual([]);

    editTask(ctx, taskOf(task.ref), { acceptanceCriteria: ['under 2 s'] }, task.version, 'agent:codex');
    apply({ key: 'F02', state: 'in_progress', tasks: [{ title: task.title, status: 'done' }] });
    expect(getTaskDetail(ctx, taskOf(task.ref)).task.status).toBe('in_review');
    const [request] = listApprovals(ctx);
    expect(request).toMatchObject({ targetType: 'task', target: task.ref, action: 'review', requestedBy: 'agent:codex' });
    approve(ctx, approvalId(request!.ref), human);
    expect(getTaskDetail(ctx, taskOf(task.ref)).task.status).toBe('done');
    expect(runDoctor(ctx, { checkSources: false }).checks.filter((c) => c.level === 'error')).toEqual([]);
  });

  it('starts a new evidence round when a package reopens a done task', () => {
    apply({ key: 'F01', state: 'in_progress', tasks: [{ title: 'Rotate session ids', status: 'in_progress' }] });
    const detail = getTaskDetail(ctx, 1);
    expect(detail.task).toMatchObject({ status: 'in_progress', evidenceRound: 2 });
    expect(detail.evidence.map((e) => e.current)).toEqual([false]);
  });

  it('shows everything a package writes and what it replaces', () => {
    const next = plan();
    Object.assign(next.phases![0]!, { name: 'Renamed', state: 'on_hold', description: 'New description.', tasks: [{ key: 'x', title: 'Extra', description: 'Task text.', status: 'ready' }, { title: 'Rate-limit logins', status: 'ready' }] });
    next.decisions = [{ key: 'F01/d1', title: 'Other title', decision: 'Other text' }, { key: 'F01/d2', title: 'Second', decision: 'Decision text.', context: 'Why.' }];
    next.questions = [{ key: 'F02/q1', text: 'A different, harmless question', answer: 'Every account.' }, { key: 'F02/q2', text: 'New?', blocking: true }];
    const v = getImport(ctx, Number(proposeImport(ctx, next, 'agent:codex').target.slice(2)));
    expect(v.phases[0]).toMatchObject({
      name: 'Renamed',
      description: 'New description.',
      source: 'docs/phases/F01.md',
      previous: { name: 'Login hardening', state: 'done', description: 'Result: sessions rotate.' },
      items: [
        { task: null, title: 'Extra', description: 'Task text.', from: null, to: 'ready' },
        { task: 'T-2', title: 'Rate-limit logins', from: 'done', to: 'ready' },
      ],
    });
    // Records that exist are shown as recorded, because applying does not rewrite them.
    expect(v.decisions).toEqual([
      expect.objectContaining({ title: 'Sessions expire after 8 hours', decision: 'Idle sessions end after 8 hours.', existing: true }),
      expect.objectContaining({ title: 'Second', decision: 'Decision text.', context: 'Why.', existing: false }),
    ]);
    expect(v.questions).toEqual([
      expect.objectContaining({ text: 'Scan only compliance files, or every ERP account?', answer: 'Every account.', existing: true }),
      expect.objectContaining({ text: 'New?', answer: null, blocking: true, existing: false }),
    ]);
  });
});
