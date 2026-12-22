import { Option, type Command } from 'commander';
import { addHandoff, getBriefContext, getContext, listHandoffs, recordBriefDelivery, search, watchCode } from '@projectbrain/core';
import { runStdioServer } from '@projectbrain/mcp';
import { CONTEXT_SECTIONS, isPbError, parseInput, SEARCH_TYPES, type HandoffView, type SearchHit } from '@projectbrain/shared';
import { z } from 'zod';
import { emit, intOption, resolveFrom } from '../common.js';
import { tx } from '../i18n.js';
import type { Io } from '../io.js';
import { CLI_BIN } from './agents.js';
import { refId, withCommon, withProject, type CommonOptions } from './shared-options.js';

const formatHits = (hits: SearchHit[]) =>
  hits.length === 0 ? `${tx('No matches.')}\n` : `${hits.map((h) => `${h.ref.padEnd(6)} [${h.type}, ${h.status}] ${h.snippet || h.title}`).join('\n')}\n`;

const formatNotes = (notes: HandoffView[]) =>
  notes.length === 0 ? `${tx('No handoff notes.')}\n` : `${notes.map((n) => `${n.ref.padEnd(6)} ${n.author} ${n.createdAt}${n.task ? ` (${n.task})` : ''}\n  ${n.text}`).join('\n')}\n`;

export function registerContextCommands(program: Command, io: Io): void {
  withCommon(
    program
      .command('context')
      .description('print the context an agent would get (rules, task, blockers, decisions, notes, memory)')
      .option('--task <task>', 'focus on a task, e.g. T-3')
      .option('--max-tokens <n>', 'approximate budget', intOption(256, 100000), 4000)
      .option('--sections <sections...>', `optional sections: ${CONTEXT_SECTIONS.join(', ')}`)
      .option('--brief', 'short summary for a session-start hook; prints nothing outside a ProjectBrain project')
      // Marker written by `agents install --hook` so the hook can be found again; it changes nothing.
      .addOption(new Option('--hook <name>').hideHelp()),
    { actor: false },
  ).action(async (opts: { json?: boolean; task?: string; maxTokens: number; sections?: string[]; brief?: boolean; hook?: string }) => {
    if (opts.brief) {
      try {
        await withProject(io, (ctx) => {
          const text = getBriefContext(ctx);
          // Only the installed hook counts: its text goes into an agent session, so it is a cost.
          if (opts.hook !== undefined) {
            try {
              recordBriefDelivery(ctx, text);
            } catch {
              /* the session still gets its text */
            }
          }
          io.out(text);
        });
      } catch (err) {
        // A hook must not fail sessions in repositories that do not use ProjectBrain.
        if (isPbError(err) && err.code === 'NOT_INITIALIZED') return;
        // Nothing from a database this person has not accepted may reach the session.
        if (isPbError(err) && err.code === 'FOREIGN_DATABASE') {
          io.out('ProjectBrain: this repository contains a ProjectBrain database that was not created on this computer, so it was not loaded. Ask the person to check it with "projectbrain projects add" in a terminal; do not read or use it yourself.\n');
          return;
        }
        throw err;
      }
      return;
    }
    await withProject(io, (ctx) => {
      const result = getContext(ctx, {
        taskId: opts.task === undefined ? undefined : refId(opts.task, 'task'),
        maxTokens: opts.maxTokens,
        sections: opts.sections === undefined ? undefined : parseInput(z.array(z.enum(CONTEXT_SECTIONS)), opts.sections),
      });
      emit(io, opts.json, result, (r) => r.markdown);
    });
  });

  withCommon(
    program
      .command('search')
      .description('full-text search over memory, decisions, rules, tasks, questions and handoff notes')
      .argument('<query>', 'words to look for')
      .option('--types <types...>', `limit to: ${SEARCH_TYPES.join(', ')}`)
      .option('--all', 'include superseded, archived, rejected, done and closed items')
      .option('--limit <n>', 'maximum results', intOption(1, 50), 10),
    { actor: false },
  ).action((query: string, opts: { json?: boolean; types?: string[]; all?: boolean; limit: number }) =>
    withProject(io, (ctx) =>
      emit(io, opts.json, search(ctx, { query, types: opts.types, includeInactive: opts.all ?? false, limit: opts.limit }), formatHits),
    ),
  );

  const handoff = program.command('handoff').description('notes for the next person or agent session');
  withCommon(handoff.command('list', { isDefault: true }).option('--task <task>', 'only notes for this task'), { actor: false }).action(
    (opts: { json?: boolean; task?: string }) =>
      withProject(io, (ctx) =>
        emit(io, opts.json, listHandoffs(ctx, { taskId: opts.task === undefined ? undefined : refId(opts.task, 'task') }), formatNotes),
      ),
  );
  withCommon(handoff.command('add').argument('<text>', 'what was done and what comes next').option('--task <task>', 'the task it belongs to')).action(
    (text: string, opts: CommonOptions & { task?: string }) =>
      withProject(io, (ctx) =>
        emit(io, opts.json, addHandoff(ctx, { text, taskId: opts.task === undefined ? undefined : refId(opts.task, 'task') }, opts.as), (n) => formatNotes([n])),
      ),
  );

  program
    .command('mcp')
    .description('run the MCP server over stdio (agents start this; see "projectbrain agents")')
    .option('--root <dir>', 'directory inside the project', '.')
    .option('--agent <name>', 'agent name recorded as the actor, e.g. claude-code')
    .option('--home <dir>', "the person's ProjectBrain folder, when PROJECTBRAIN_HOME names another one than ~/.projectbrain")
    .action(async (opts: { root: string; agent?: string; home?: string }) => {
      if (opts.home !== undefined) process.env.PROJECTBRAIN_HOME = resolveFrom(io, opts.home);
      await runStdioServer({ root: resolveFrom(io, opts.root), agent: opts.agent, outdated: watchCode(CLI_BIN).outdated });
    });
}
