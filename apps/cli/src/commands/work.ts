import type { Command } from 'commander';
import {
  addDependencies,
  addQuestion,
  addTask,
  answerQuestion,
  closeQuestion,
  editTask,
  getDecision,
  getMemoryEntry,
  getQuestion,
  getRule,
  getTask,
  getTaskDetail,
  listDecisions,
  listMemory,
  listQuestions,
  listRules,
  listTasks,
  moveTask,
  proposeDecision,
  proposeMemory,
  proposeRule,
  removeDependencies,
  submitEvidence,
} from '@projectbrain/core';
import { EVIDENCE_KINDS, LIFECYCLE_STATUSES, parseInput, TASK_STATUSES, type LifecycleStatus, type TaskStatus } from '@projectbrain/shared';
import { z } from 'zod';
import { emit, intOption } from '../common.js';
import {
  formatEvidence,
  formatTaskDetail,
  formatDecision,
  formatDecisions,
  formatMemory,
  formatMemoryList,
  formatProposal,
  formatQuestion,
  formatQuestions,
  formatRule,
  formatRules,
  formatTask,
  formatTasks,
} from '../format-entities.js';
import type { Io } from '../io.js';
import { refId, withCommon, withProject, type CommonOptions } from './shared-options.js';

type ListOpts = { json?: boolean; all?: boolean; status?: string[] };

function lifecycleFilter(opts: ListOpts): readonly LifecycleStatus[] | 'all' | undefined {
  if (opts.all) return 'all';
  if (opts.status) return parseInput(z.array(z.enum(LIFECYCLE_STATUSES)), opts.status);
  return undefined;
}

function listCommand(group: Command, what: string): Command {
  return withCommon(group.command('list', { isDefault: true }).description(`list ${what} (proposed, active and stale by default)`), { actor: false })
    .option('--all', 'include superseded, archived and rejected')
    .option('--status <statuses...>', `only these statuses: ${LIFECYCLE_STATUSES.join(', ')}`);
}

export function registerWorkCommands(program: Command, io: Io): void {
  // -- decisions ------------------------------------------------------------
  const decisions = program.command('decisions').description('architecture and product decisions (approval required)');
  listCommand(decisions, 'decisions').action((opts: ListOpts) =>
    withProject(io, (ctx) => emit(io, opts.json, listDecisions(ctx, lifecycleFilter(opts)), formatDecisions)),
  );
  withCommon(decisions.command('show').argument('<decision>', 'e.g. D-1'), { actor: false }).action((ref: string, opts: CommonOptions) =>
    withProject(io, (ctx) => emit(io, opts.json, getDecision(ctx, refId(ref, 'decision')), formatDecision)),
  );
  withCommon(
    decisions
      .command('propose')
      .description('propose a decision; it stays inactive until a person approves it')
      .requiredOption('--title <text>', 'short title')
      .requiredOption('--decision <text>', 'what was decided')
      .option('--context <text>', 'why this came up')
      .option('--consequences <text>', 'trade-offs and follow-ups')
      .option('--supersedes <decision>', 'an active decision this one replaces, e.g. D-1'),
  ).action((opts: CommonOptions & { title: string; decision: string; context?: string; consequences?: string; supersedes?: string }) =>
    withProject(io, (ctx) =>
      emit(
        io,
        opts.json,
        proposeDecision(
          ctx,
          {
            title: opts.title,
            decision: opts.decision,
            context: opts.context,
            consequences: opts.consequences,
            supersedes: opts.supersedes === undefined ? undefined : refId(opts.supersedes, 'decision'),
          },
          opts.as,
        ),
        formatProposal,
      ),
    ),
  );

  // -- rules ----------------------------------------------------------------
  const rules = program.command('rules').description('project rules agents must follow (approval required)');
  listCommand(rules, 'rules').action((opts: ListOpts) => withProject(io, (ctx) => emit(io, opts.json, listRules(ctx, lifecycleFilter(opts)), formatRules)));
  withCommon(rules.command('show').argument('<rule>', 'e.g. R-1'), { actor: false }).action((ref: string, opts: CommonOptions) =>
    withProject(io, (ctx) => emit(io, opts.json, getRule(ctx, refId(ref, 'rule')), formatRule)),
  );
  withCommon(
    rules
      .command('propose')
      .description('propose a rule; it stays inactive until a person approves it')
      .argument('<text>', 'the rule')
      .option('--advisory', 'a recommendation rather than a mandatory rule')
      .option('--scope <text>', 'where it applies, e.g. "apps/web" or "migrations"'),
  ).action((text: string, opts: CommonOptions & { advisory?: boolean; scope?: string }) =>
    withProject(io, (ctx) =>
      emit(io, opts.json, proposeRule(ctx, { text, severity: opts.advisory ? 'advisory' : 'mandatory', scope: opts.scope }, opts.as), formatProposal),
    ),
  );

  // -- memory ---------------------------------------------------------------
  const memory = program.command('memory').description('facts, observations and assumptions with provenance');
  listCommand(memory, 'memory entries').action((opts: ListOpts) =>
    withProject(io, (ctx) => emit(io, opts.json, listMemory(ctx, lifecycleFilter(opts)), formatMemoryList)),
  );
  withCommon(memory.command('show').argument('<memory>', 'e.g. M-4'), { actor: false }).action((ref: string, opts: CommonOptions) =>
    withProject(io, (ctx) => emit(io, opts.json, getMemoryEntry(ctx, refId(ref, 'memory')), formatMemory)),
  );
  withCommon(
    memory
      .command('propose')
      .description('propose a memory entry; it stays inactive until a person approves it')
      .requiredOption('--kind <kind>', 'fact, observation or assumption')
      .requiredOption('--summary <text>', 'the statement')
      .option('--key <key>', 'stable identity, e.g. api.auth-flow')
      .option('--source <path>', 'repository file that backs it; changes to it mark the entry stale'),
  ).action((opts: CommonOptions & { kind: string; summary: string; key?: string; source?: string }) =>
    withProject(io, (ctx) =>
      emit(io, opts.json, proposeMemory(ctx, { kind: opts.kind, summary: opts.summary, key: opts.key, sourcePath: opts.source }, opts.as), formatProposal),
    ),
  );

  // -- tasks ----------------------------------------------------------------
  const tasks = program.command('tasks').description('work items with a lifecycle and optimistic versioning');
  withCommon(tasks.command('list', { isDefault: true }).description('list tasks (all statuses by default)'), { actor: false })
    .option('--status <statuses...>', `only these statuses: ${TASK_STATUSES.join(', ')}`)
    .action((opts: { json?: boolean; status?: string[] }) =>
      withProject(io, (ctx) => {
        const statuses = opts.status ? (parseInput(z.array(z.enum(TASK_STATUSES)), opts.status) as TaskStatus[]) : undefined;
        emit(io, opts.json, listTasks(ctx, statuses), formatTasks);
      }),
    );
  withCommon(tasks.command('show').description('a task with its phase, dependencies, evidence and gate').argument('<task>', 'e.g. T-1'), { actor: false }).action(
    (ref: string, opts: CommonOptions) => withProject(io, (ctx) => emit(io, opts.json, getTaskDetail(ctx, refId(ref, 'task')), formatTaskDetail)),
  );
  withCommon(
    tasks
      .command('add')
      .description('create a task in the backlog')
      .argument('<title>', 'short title')
      .option('--description <text>', 'details')
      .option('--criteria <criteria...>', 'acceptance criteria, one argument each')
      .option('--ready', 'create it as ready instead of backlog')
      .option('--phase <phase>', 'put it in a phase, e.g. P-1')
      .option('--depends-on <tasks...>', 'tasks that must be done first, e.g. T-1 T-2')
      .option('--review', "require a person's review before done"),
  ).action(
    (
      title: string,
      opts: CommonOptions & { description?: string; criteria?: string[]; ready?: boolean; phase?: string; dependsOn?: string[]; review?: boolean },
    ) =>
      withProject(io, (ctx) =>
        emit(
          io,
          opts.json,
          addTask(
            ctx,
            {
              title,
              description: opts.description,
              acceptanceCriteria: opts.criteria ?? [],
              status: opts.ready ? 'ready' : 'backlog',
              phaseId: opts.phase === undefined ? undefined : refId(opts.phase, 'phase'),
              dependsOn: (opts.dependsOn ?? []).map((d) => refId(d, 'task')),
              requiresReview: opts.review ? true : undefined,
            },
            opts.as,
          ),
          formatTask,
        ),
      ),
  );
  withCommon(
    tasks
      .command('move')
      .description('change a task status')
      .argument('<task>', 'e.g. T-1')
      .argument('<status>', TASK_STATUSES.join(' | '))
      .option('--expected-version <n>', 'fail if the task changed since you read it', intOption(0, Number.MAX_SAFE_INTEGER)),
  ).action((ref: string, status: string, opts: CommonOptions & { expectedVersion?: number }) =>
    withProject(io, (ctx) => {
      const id = refId(ref, 'task');
      const expected = opts.expectedVersion ?? getTask(ctx, id).version;
      emit(io, opts.json, moveTask(ctx, id, status, expected, opts.as), formatTask);
    }),
  );
  withCommon(
    tasks
      .command('edit')
      .description('change title, description, acceptance criteria (starts a new evidence round), phase or review requirement')
      .argument('<task>', 'e.g. T-1')
      .option('--title <text>', 'new title')
      .option('--description <text>', 'new description')
      .option('--criteria <criteria...>', 'replace the acceptance criteria')
      .option('--phase <phase>', 'move it to a phase (P-n), or "none"')
      .option('--review', "require a person's review before done (only a person can remove it: tasks waive-review)")
      .option('--expected-version <n>', 'fail if the task changed since you read it', intOption(0, Number.MAX_SAFE_INTEGER)),
  ).action(
    (ref: string, opts: CommonOptions & { title?: string; description?: string; criteria?: string[]; phase?: string; review?: boolean; expectedVersion?: number }) =>
      withProject(io, (ctx) => {
        const id = refId(ref, 'task');
        const expected = opts.expectedVersion ?? getTask(ctx, id).version;
        const phaseId = opts.phase === undefined ? undefined : opts.phase.toLowerCase() === 'none' ? null : refId(opts.phase, 'phase');
        emit(
          io,
          opts.json,
          editTask(
            ctx,
            id,
            { title: opts.title, description: opts.description, acceptanceCriteria: opts.criteria, phaseId, requiresReview: opts.review ? true : undefined },
            expected,
            opts.as,
          ),
          formatTask,
        );
      }),
  );
  for (const [name, add] of [
    ['depend', true],
    ['undepend', false],
  ] as const) {
    withCommon(
      tasks
        .command(name)
        .description(add ? 'make a task wait for other tasks (cycles are refused)' : 'remove dependencies')
        .argument('<task>', 'e.g. T-2')
        .requiredOption('--on <tasks...>', 'e.g. T-1')
        .option('--expected-version <n>', 'fail if the task changed since you read it', intOption(0, Number.MAX_SAFE_INTEGER)),
    ).action((ref: string, opts: CommonOptions & { on: string[]; expectedVersion?: number }) =>
      withProject(io, (ctx) => {
        const id = refId(ref, 'task');
        const expected = opts.expectedVersion ?? getTask(ctx, id).version;
        const on = opts.on.map((d) => refId(d, 'task'));
        emit(io, opts.json, (add ? addDependencies : removeDependencies)(ctx, id, on, expected, opts.as), formatTask);
      }),
    );
  }
  withCommon(
    tasks
      .command('evidence')
      .description('record evidence for a task in progress (an attestation: ProjectBrain does not run anything to check it)')
      .argument('<task>', 'e.g. T-1')
      .requiredOption('--kind <kind>', EVIDENCE_KINDS.join(' | '))
      .requiredOption('--summary <text>', 'what was done or shown, e.g. "pnpm test: 42 passed"')
      .option('--details <text>', 'output excerpt, commit hash or file list')
      .option('--criteria <numbers...>', 'acceptance criteria it covers (1-based); default: all'),
  ).action((ref: string, opts: CommonOptions & { kind: string; summary: string; details?: string; criteria?: string[] }) =>
    withProject(io, (ctx) =>
      emit(
        io,
        opts.json,
        submitEvidence(
          ctx,
          refId(ref, 'task'),
          { kind: opts.kind, summary: opts.summary, details: opts.details, criteria: opts.criteria?.map((c) => Number(c)) },
          opts.as,
        ),
        formatEvidence,
      ),
    ),
  );

  // -- questions ------------------------------------------------------------
  const questions = program.command('questions').description('unresolved questions and blockers');
  withCommon(questions.command('list', { isDefault: true }).description('list open questions'), { actor: false })
    .option('--all', 'include answered and closed questions')
    .action((opts: { json?: boolean; all?: boolean }) =>
      withProject(io, (ctx) => emit(io, opts.json, listQuestions(ctx, { includeClosed: opts.all }), formatQuestions)),
    );
  withCommon(questions.command('show').argument('<question>', 'e.g. Q-1'), { actor: false }).action((ref: string, opts: CommonOptions) =>
    withProject(io, (ctx) => emit(io, opts.json, getQuestion(ctx, refId(ref, 'question')), formatQuestion)),
  );
  withCommon(
    questions
      .command('add')
      .description('record an unresolved question')
      .argument('<text>', 'the question')
      .option('--blocking', 'work cannot continue until it is answered')
      .option('--task <task>', 'the task it belongs to, e.g. T-2'),
  ).action((text: string, opts: CommonOptions & { blocking?: boolean; task?: string }) =>
    withProject(io, (ctx) =>
      emit(
        io,
        opts.json,
        addQuestion(ctx, { text, blocking: opts.blocking ?? false, taskId: opts.task === undefined ? undefined : refId(opts.task, 'task') }, opts.as),
        formatQuestion,
      ),
    ),
  );
  withCommon(
    questions
      .command('answer')
      .argument('<question>', 'e.g. Q-1')
      .argument('<answer>', 'the answer')
      .option('--expected-version <n>', 'fail if the question changed since you read it', intOption(0, Number.MAX_SAFE_INTEGER)),
  ).action((ref: string, answer: string, opts: CommonOptions & { expectedVersion?: number }) =>
    withProject(io, (ctx) => {
      const id = refId(ref, 'question');
      const expected = opts.expectedVersion ?? getQuestion(ctx, id).version;
      emit(io, opts.json, answerQuestion(ctx, id, { answer }, expected, opts.as), formatQuestion);
    }),
  );
  withCommon(
    questions
      .command('close')
      .argument('<question>', 'e.g. Q-1')
      .option('--expected-version <n>', 'fail if the question changed since you read it', intOption(0, Number.MAX_SAFE_INTEGER)),
  ).action((ref: string, opts: CommonOptions & { expectedVersion?: number }) =>
    withProject(io, (ctx) => {
      const id = refId(ref, 'question');
      const expected = opts.expectedVersion ?? getQuestion(ctx, id).version;
      emit(io, opts.json, closeQuestion(ctx, id, expected, opts.as), formatQuestion);
    }),
  );
}
