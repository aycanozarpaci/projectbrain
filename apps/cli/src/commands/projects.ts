import type { Command } from 'commander';
import { findProjectRoot, forgetProject, getSummary, listRegisteredProjects, openProject, registerProject, registryPath, resolveProjectRef, setProjectTitle, type ListedProject, type ProjectSummary } from '@projectbrain/core';
import { PbError, msg } from '@projectbrain/shared';
import { emit, resolveFrom } from '../common.js';
import { statusWord } from '../format.js';
import { translateText, tx } from '../i18n.js';
import type { Io } from '../io.js';
import { askAboutForeignProject } from './shared-options.js';

interface ProjectRow extends ListedProject {
  summary: Pick<ProjectSummary, 'tasks' | 'approvals' | 'questions'> | null;
  error?: string;
}

function rows(): ProjectRow[] {
  return listRegisteredProjects().map((p) => {
    if (!p.available) return { ...p, summary: null };
    try {
      const ctx = openProject(p.root);
      try {
        const s = getSummary(ctx);
        return { ...p, summary: { tasks: s.tasks, approvals: s.approvals, questions: s.questions } };
      } finally {
        ctx.close();
      }
    } catch (err) {
      return { ...p, summary: null, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

function formatRows(list: ProjectRow[]): string {
  if (list.length === 0) return `${tx('No projects registered yet. Run "projectbrain init" in a repository, or "projectbrain projects add <dir>".')}\n`;
  const width = Math.max(...list.map((p) => p.name.length));
  const lines = list.map((p) => {
    const head = `${p.name.padEnd(width)}  ${p.uid.slice(0, 8)}  ${p.root}${p.title === p.name ? '' : `  "${p.title}"`}`;
    if (!p.available) return `${head}\n    ${tx('missing: no ProjectBrain database there any more ("projectbrain projects forget {uid}" removes the entry)', { uid: p.uid.slice(0, 8) })}`;
    if (p.summary === null) return `${head}\n    ${tx('cannot open: {reason}', { reason: p.error === undefined ? tx('unknown error') : translateText(p.error) })}`;
    const s = p.summary;
    const parts = [
      tx('{n} pending approval(s)', { n: s.approvals.pending }),
      `${s.tasks.in_progress} ${statusWord('in_progress')}`,
      `${s.tasks.in_review} ${statusWord('in_review')}`,
      `${s.tasks.ready} ${statusWord('ready')}`,
      tx('{n} blocking question(s)', { n: s.questions.blocking }),
    ];
    return `${head}\n    ${parts.join(', ')}`;
  });
  return `${lines.join('\n')}\n\n${tx('Registry: {file}', { file: registryPath() })}\n`;
}

export function registerProjectCommands(program: Command, io: Io): void {
  const projects = program.command('projects').description('the ProjectBrain projects on this machine (local registry)');

  projects
    .command('list', { isDefault: true })
    .description('list registered projects with what waits for you')
    .option('--json', 'print machine-readable JSON')
    .action((opts: { json?: boolean }) => emit(io, opts.json, rows(), formatRows));

  projects
    .command('add')
    .description('register an existing ProjectBrain project (init and status do this automatically); asks before it accepts a database that was not created on this computer')
    .argument('[dir]', 'directory inside the project', '.')
    .option('--json', 'print machine-readable JSON')
    .action(async (dir: string, opts: { json?: boolean }) => {
      const root = findProjectRoot(resolveFrom(io, dir));
      if (root !== null) await askAboutForeignProject(io, root);
      const ctx = openProject(resolveFrom(io, dir));
      try {
        const entry = registerProject({ uid: ctx.uid, name: ctx.projectName, root: ctx.root });
        emit(io, opts.json, entry, (e) => `${tx('Registered "{name}" ({uid}) at {root}.', { name: e.name, uid: e.uid.slice(0, 8), root: e.root })}\n`);
      } finally {
        ctx.close();
      }
    });

  projects
    .command('rename')
    .description('give a project the name the dashboard shows; its folder and the name agents use stay the same')
    .argument('<project>', 'name, uid or path')
    .argument('[name]', 'the name to show')
    .option('--clear', 'show the folder name again')
    .option('--json', 'print machine-readable JSON')
    .action((ref: string, name: string | undefined, opts: { clear?: boolean; json?: boolean }) => {
      if ((name === undefined || name.trim() === '') === !opts.clear) throw new PbError('VALIDATION', tx('give either a name or --clear'));
      const { root, entry } = resolveProjectRef(ref, io.cwd);
      if (entry === null) throw new PbError('NOT_FOUND', msg('{dir} is not in the registry', { dir: root }));
      emit(io, opts.json, setProjectTitle(entry.uid, opts.clear ? null : name!), (e) => `${tx('The dashboard shows "{name}" as "{title}".', { name: e.name, title: e.title })}\n`);
    });

  projects
    .command('forget')
    .description('remove a project from the registry; its database is not touched')
    .argument('<project>', 'name, uid or path')
    .option('--json', 'print machine-readable JSON')
    .action((ref: string, opts: { json?: boolean }) => {
      const entry = forgetProject(ref, io.cwd);
      emit(io, opts.json, entry, (e) => `${tx('Removed "{name}" ({root}) from the registry. Its .projectbrain database was not touched.', { name: e.name, root: e.root })}\n`);
    });
}
