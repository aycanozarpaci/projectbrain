import type { Command } from 'commander';
import { getStatus, initProject, openProject, registerProject, registryPath, type ProjectContext } from '@projectbrain/core';
import { isPbError } from '@projectbrain/shared';
import { emit, intOption, resolveFrom } from '../common.js';
import { formatInit, formatStatus } from '../format.js';
import { translateText, tx } from '../i18n.js';
import type { Io } from '../io.js';
import { askAboutForeignProject } from './shared-options.js';

/**
 * Adds the project to the local registry; a broken registry is a warning, never a failure.
 * Only a first registration is announced: a refresh of a known project says nothing about it.
 */
export function registerQuietly(io: Io, ctx: ProjectContext, announce: boolean): void {
  try {
    const entry = registerProject({ uid: ctx.uid, name: ctx.projectName, root: ctx.root });
    if (announce && entry.registeredAt === entry.lastSeenAt) io.out(`${tx('Registered as project "{name}" in {file} (see "projectbrain projects").', { name: entry.name, file: registryPath() })}\n`);
  } catch (err) {
    io.err(`${tx('warning: the project was not added to the project registry: {reason}', { reason: translateText(isPbError(err) || err instanceof Error ? err.message : String(err)) })}\n`);
  }
}

export function registerDiscoveryCommands(program: Command, io: Io): void {
  program
    .command('init')
    .description('scan this repository safely and create or refresh its ProjectBrain database')
    .argument('[dir]', 'repository root', '.')
    .option('--json', 'print machine-readable JSON')
    .option('--max-depth <n>', 'directory depth searched below the root', intOption(0, 12), 4)
    .action(async (dir: string, opts: { json?: boolean; maxDepth: number }) => {
      await askAboutForeignProject(io, resolveFrom(io, dir));
      const { ctx, result } = initProject(resolveFrom(io, dir), { maxDepth: opts.maxDepth });
      try {
        emit(io, opts.json, result, formatInit);
        registerQuietly(io, ctx, !opts.json);
      } finally {
        ctx.close();
      }
    });

  program
    .command('status')
    .description('re-check sources, mark changed facts stale and show the project summary')
    .argument('[dir]', 'directory inside the project', '.')
    .option('--json', 'print machine-readable JSON')
    .action((dir: string, opts: { json?: boolean }) => {
      const ctx = openProject(resolveFrom(io, dir));
      try {
        emit(io, opts.json, getStatus(ctx), formatStatus);
        registerQuietly(io, ctx, false);
      } finally {
        ctx.close();
      }
    });
}
