import { relative, resolve } from 'node:path';
import type { Command } from 'commander';
import { getImport, listImports, proposeImportFile } from '@projectbrain/core';
import { emit, windowWidth } from '../common.js';
import { formatImport, formatImportProposal, formatImports } from '../format-entities.js';
import type { Io } from '../io.js';
import { refId, withCommon, withProject, type CommonOptions } from './shared-options.js';

/**
 * Import packages (v1.0): an agent reads an existing project's plan files, writes one JSON package
 * and proposes it; a person approves or rejects the whole package with `projectbrain review`.
 */
export function registerImportCommands(program: Command, io: Io): void {
  const imports = program
    .command('imports')
    .description("packages of phases, tasks, decisions and questions read from a project's own plan files (approval required)");
  withCommon(imports.command('list', { isDefault: true }).description('list import packages'), { actor: false }).action((opts: CommonOptions) =>
    withProject(io, (ctx) => emit(io, opts.json, listImports(ctx), (l) => formatImports(l, windowWidth(io)))),
  );
  withCommon(imports.command('show').description('show what a package contains').argument('<import>', 'e.g. I-1'), { actor: false }).action((ref: string, opts: CommonOptions) =>
    withProject(io, (ctx) => emit(io, opts.json, getImport(ctx, refId(ref, 'import')), (i) => formatImport(i, windowWidth(io)))),
  );
  withCommon(
    imports
      .command('propose')
      .description('propose the package in a JSON file inside the repository; nothing is written until a person approves it')
      .argument('<file>', 'package file, e.g. .projectbrain/imports/plan.json'),
  ).action((file: string, opts: CommonOptions) =>
    withProject(io, (ctx) => emit(io, opts.json, proposeImportFile(ctx, relative(ctx.root, resolve(io.cwd, file)), opts.as), formatImportProposal)),
  );
}
