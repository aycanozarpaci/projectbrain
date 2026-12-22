import { existsSync, writeFileSync } from 'node:fs';
import type { Command } from 'commander';
import { exportSnapshot, getPhase, getTask, listPhases, nextWork, renderExportMarkdown, runDoctor } from '@projectbrain/core';
import { addPhase, editPhase, removePhase, waiveTaskReview } from '@projectbrain/core/trusted';
import { parseInput, PbError, PHASE_STATES } from '@projectbrain/shared';
import { z } from 'zod';
import { emit, EXIT, intOption, resolveFrom } from '../common.js';
import { formatDoctor, formatNext, formatPhase, formatPhases, formatTask } from '../format-entities.js';
import { inline, NAME_CELLS, sentence } from '../agent-text.js';
import { tx } from '../i18n.js';
import type { Io } from '../io.js';
import { confirmHuman, refId, withCommon, withProject } from './shared-options.js';

/** Phases, `next`, `doctor`, `export`, and waiving a review requirement. */
export function registerExecutionCommands(program: Command, io: Io, setExitCode: (code: number) => void): void {
  withCommon(program.command('next').description('what to work on: in progress, in review, ready (dependencies done), waiting, blocked'), {
    actor: false,
  }).action((opts: { json?: boolean }) => withProject(io, (ctx) => emit(io, opts.json, nextWork(ctx), formatNext)));

  // -- phases ---------------------------------------------------------------
  const phases = program.command('phases').description('ordered groups of tasks; changing them needs a person at an interactive terminal');
  withCommon(phases.command('list', { isDefault: true }).description('list phases in order'), { actor: false }).action((opts: { json?: boolean }) =>
    withProject(io, (ctx) => emit(io, opts.json, listPhases(ctx), formatPhases)),
  );
  withCommon(phases.command('show').argument('<phase>', 'e.g. P-1'), { actor: false }).action((ref: string, opts: { json?: boolean }) =>
    withProject(io, (ctx) => emit(io, opts.json, getPhase(ctx, refId(ref, 'phase')), formatPhase)),
  );
  withCommon(
    phases
      .command('add')
      .description('add a phase (interactive terminal and confirmation code required)')
      .argument('<name>', 'e.g. "MVP"')
      .option('--description <text>', 'what the phase is for')
      .option('--position <n>', '1-based position; default: last', intOption(1, 10_000))
      .option('--review', "tasks in this phase require a person's review before done"),
    { actor: false },
  ).action((name: string, opts: { json?: boolean; description?: string; position?: number; review?: boolean }) =>
    withProject(io, async (ctx) => {
      const line = opts.position
        ? tx('Add phase "{name}" at position {position}', { name, position: opts.position })
        : tx('Add phase "{name}"', { name });
      const confirmation = await confirmHuman(io, [`${line}${opts.review ? ` (${tx('review required')})` : ''}`], tx('add the phase'));
      emit(io, opts.json, addPhase(ctx, { name, description: opts.description, position: opts.position, requiresReview: opts.review ?? false }, confirmation), formatPhase);
    }),
  );
  withCommon(
    phases
      .command('edit')
      .description('rename, describe, reorder or change the review requirement (interactive terminal required)')
      .argument('<phase>', 'e.g. P-1')
      .option('--name <text>', 'new name')
      .option('--description <text>', 'new description')
      .option('--position <n>', 'new 1-based position', intOption(1, 10_000))
      .option('--review', "require review for the phase's unfinished tasks")
      .option('--no-review', 'new tasks in this phase will not require review (tasks already marked keep it)')
      .option('--state <state>', `stated state: ${PHASE_STATES.join(', ')}, or "auto" to derive it from the tasks`)
      .option('--note <text>', 'what the phase waits for, or why it is on hold ("" clears it)'),
    { actor: false },
  ).action((ref: string, opts: { json?: boolean; name?: string; description?: string; position?: number; review?: boolean; state?: string; note?: string }) =>
    withProject(io, async (ctx) => {
      const id = refId(ref, 'phase');
      const phase = getPhase(ctx, id);
      const state = opts.state === undefined ? undefined : opts.state === 'auto' ? null : parseInput(z.enum(PHASE_STATES), opts.state);
      const stateNote = opts.note === undefined ? undefined : opts.note.trim() === '' ? null : opts.note;
      const changes = { name: opts.name, description: opts.description, position: opts.position, requiresReview: opts.review, state, stateNote };
      const shown = Object.entries(changes).filter(([, v]) => v !== undefined).map(([k, v]) => `  ${k}: ${String(v)}`);
      const confirmation = await confirmHuman(io, [sentence(tx('Change {ref} {name}:', { ref: phase.ref, name: inline(phase.name, NAME_CELLS) }), io.columns), ...shown], tx('change {ref}', { ref: phase.ref }));
      emit(io, opts.json, editPhase(ctx, id, changes, phase.version, confirmation), formatPhase);
    }),
  );
  withCommon(phases.command('remove').description('remove an empty phase (interactive terminal required)').argument('<phase>', 'e.g. P-1'), {
    actor: false,
  }).action((ref: string, opts: { json?: boolean }) =>
    withProject(io, async (ctx) => {
      const id = refId(ref, 'phase');
      const phase = getPhase(ctx, id);
      const confirmation = await confirmHuman(io, [sentence(tx('Remove {ref} {name}', { ref: phase.ref, name: inline(phase.name, NAME_CELLS) }), io.columns)], tx('remove {ref}', { ref: phase.ref }));
      emit(io, opts.json, removePhase(ctx, id, confirmation), (r) => `${tx('{ref} removed.', { ref: r.ref })}\n`);
    }),
  );

  // -- review requirement -----------------------------------------------------
  withCommon(
    program
      .commands.find((c) => c.name() === 'tasks')!
      .command('waive-review')
      .description("remove a task's review requirement (interactive terminal and confirmation code required)")
      .argument('<task>', 'e.g. T-1')
      .requiredOption('--reason <text>', 'why no review is needed'),
    { actor: false },
  ).action((ref: string, opts: { json?: boolean; reason: string }) =>
    withProject(io, async (ctx) => {
      const id = refId(ref, 'task');
      const task = getTask(ctx, id);
      const confirmation = await confirmHuman(
        io,
        [sentence(tx('Waive the review requirement of {ref} {title}: {reason}', { ref: task.ref, title: inline(task.title, NAME_CELLS), reason: opts.reason }), io.columns)],
        tx('waive review for {ref}', { ref: task.ref }),
      );
      emit(io, opts.json, waiveTaskReview(ctx, id, opts.reason, confirmation), formatTask);
    }),
  );

  // -- doctor and export ------------------------------------------------------
  withCommon(program.command('doctor').description('check the database, the event journal, approvals, tasks and sources (exit code 5 on errors)'), {
    actor: false,
  }).action((opts: { json?: boolean }) =>
    withProject(io, (ctx) => {
      const result = runDoctor(ctx);
      emit(io, opts.json, result, formatDoctor);
      if (!result.ok) setExitCode(EXIT.problems);
    }),
  );

  program
    .command('export')
    .description('write a readable snapshot (JSON or Markdown) for backup and review; not a sync format')
    .option('--format <format>', 'json | markdown', 'json')
    .option('--out <file>', 'write to a file instead of stdout')
    .option('--force', 'overwrite --out if it exists')
    .option('--events', 'include the full event journal (JSON only)')
    .action((opts: { format: string; out?: string; force?: boolean; events?: boolean }) =>
      withProject(io, (ctx) => {
        if (opts.format !== 'json' && opts.format !== 'markdown') throw new PbError('VALIDATION', tx('--format must be json or markdown, not "{format}"', { format: opts.format }));
        if (opts.events && opts.format !== 'json') throw new PbError('VALIDATION', tx('--events works only with --format json'));
        const snapshot = exportSnapshot(ctx, { includeEvents: opts.events ?? false });
        const text = opts.format === 'json' ? `${JSON.stringify(snapshot, null, 2)}\n` : renderExportMarkdown(snapshot);
        if (opts.out === undefined) {
          io.out(text);
          return;
        }
        const target = resolveFrom(io, opts.out);
        if (existsSync(target) && !opts.force) throw new PbError('VALIDATION', tx('{file} exists; pass --force to overwrite it', { file: target }));
        writeFileSync(target, text);
        io.err(`${tx('Wrote {file}', { file: target })}\n`);
      }),
    );
}
