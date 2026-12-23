import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, parse, relative } from 'node:path';
import type { Command } from 'commander';
import { AGENTS, DB_RELATIVE_PATH, foreignProject, getSummary, initProject, openProject, recordIntegration, samePath, type AgentName, type ProjectContext, type ProjectSummary } from '@projectbrain/core';
import { startOver } from '@projectbrain/core/trusted';
import { PbError, TASK_STATUSES } from '@projectbrain/shared';
import { DEFAULT_UI_PORT } from '@projectbrain/web';
import { EXIT, resolveFrom } from '../common.js';
import { formatStack } from '../format.js';
import { tx } from '../i18n.js';
import type { Io } from '../io.js';
import { assertLastingInstall, carryOut, changedFiles, CLI_BIN, planInstall, registerByHand, type AgentPlan } from './agents.js';
import { registerQuietly } from './discovery.js';
import { askAboutForeignProject, askYesNo, confirmHuman } from './shared-options.js';
import { runDashboard } from './ui.js';

interface SetupOptions {
  claude?: boolean;
  codex?: boolean;
  gemini?: boolean;
  yes?: boolean;
  open: boolean;
}

const AGENT_NAMES: Record<AgentName, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };

/**
 * The folder to set up: the one given, else the project or repository the person stands in. Not
 * their home folder or a whole drive, which is where a terminal opens by itself.
 */
function projectFolder(io: Io, dir: string | undefined): string {
  const start = resolveFrom(io, dir ?? '.');
  const home = homedir();
  let root = start;
  for (let at = start; dir === undefined; at = dirname(at)) {
    if (existsSync(join(at, DB_RELATIVE_PATH)) || (existsSync(join(at, '.git')) && !samePath(at, home))) {
      root = at;
      break;
    }
    if (dirname(at) === at) break;
  }
  if (samePath(root, home) || samePath(root, parse(root).root)) {
    throw new PbError('VALIDATION', tx('{dir} is not a project folder. Go to your project first (cd path/to/your/project) and run "projectbrain setup" there.', { dir: root }));
  }
  return root;
}

/** Work people and agents recorded; what the scan finds by itself does not count. */
function hasWork(s: ProjectSummary): boolean {
  return TASK_STATUSES.some((k) => s.tasks[k] > 0) || s.decisions.active + s.rules.active + s.questions.open + s.approvals.pending > 0;
}

/** Asks what to do with a project that was used before. True when its database was put aside. */
async function askAboutEarlierWork(io: Io, root: string): Promise<boolean> {
  if (!existsSync(join(root, DB_RELATIVE_PATH))) return false;
  let ctx: ProjectContext;
  try {
    ctx = openProject(root);
  } catch (err) {
    // An init that was stopped halfway: the next scan goes on with it.
    if (err instanceof PbError && err.code === 'NOT_INITIALIZED') return false;
    throw err;
  }
  let summary: ProjectSummary;
  try {
    summary = getSummary(ctx);
  } finally {
    ctx.close();
  }
  if (!hasWork(summary)) return false;
  io.out(
    `${tx('ProjectBrain already has records of this project:')}\n  ${tx('{tasks} tasks, {decisions} decisions, {rules} rules, {questions} open questions, {approvals} requests that wait for you', {
      tasks: TASK_STATUSES.reduce((n, k) => n + summary.tasks[k], 0),
      decisions: summary.decisions.active,
      rules: summary.rules.active,
      questions: summary.questions.open,
      approvals: summary.approvals.pending,
    })}\n\n  1  ${tx('Continue with them')}\n  2  ${tx('Start over; they move to a backup folder, nothing is deleted')}\n`,
  );
  let answer = (await io.prompter.ask(`${tx('Your choice [1]:')} `)).trim();
  while (!['', '1', '2'].includes(answer)) answer = (await io.prompter.ask(`${tx('Type 1 or 2 [1]:')} `)).trim();
  io.out('\n');
  if (answer !== '2') return false;
  const confirmation = await confirmHuman(io, [tx('Agents will no longer see the old rules, decisions and tasks.')], tx('start over'));
  const backup = startOver(root, confirmation);
  io.out(`${tx('The old records are in {dir}.', { dir: relative(root, backup).replace(/\\/g, '/') })}\n\n`);
  return true;
}

/** One line per thing that will change, instead of the full diff `agents install` shows. */
function describePlan(plan: AgentPlan, agents: AgentName[]): string[] {
  const files = changedFiles(plan);
  const lines: string[] = [];
  if (agents.includes('claude') && plan.claude !== null && plan.claude.add.length > 0) lines.push(tx('Claude Code: gets the ProjectBrain tools in this folder (nowhere else)'));
  for (const file of files) {
    if (file.startsWith('.claude/')) lines.push(tx('Claude Code: reads your rules and the open task when a session starts ({file})', { file }));
    else lines.push(tx('{agent}: gets the ProjectBrain tools in this folder ({file})', { agent: file.startsWith('.codex/') ? AGENT_NAMES.codex : AGENT_NAMES.gemini, file }));
  }
  return lines;
}

export function registerSetupCommand(program: Command, io: Io, waitForStop: () => Promise<void>, setExitCode: (code: number) => void): void {
  program
    .command('setup')
    .description('set up ProjectBrain in this project, step by step: scan it, connect the coding agents you have, open the dashboard')
    .argument('[dir]', 'project folder (default: the repository you are in)')
    .option('--claude', 'connect Claude Code; without --claude, --codex or --gemini, every agent found on this computer')
    .option('--codex', 'connect Codex')
    .option('--gemini', 'connect Gemini CLI')
    .option('--yes', 'connect the agents without asking and keep existing records; for scripts')
    .option('--no-open', 'do not offer to open the dashboard')
    .action(async (dir: string | undefined, opts: SetupOptions) => {
      const person = io.prompter.isInteractive();
      if (!person && !opts.yes) {
        throw new PbError('NON_INTERACTIVE', tx('setup asks questions; run it in an interactive terminal, or pass --yes. Nothing was changed.'));
      }
      assertLastingInstall(CLI_BIN);
      const root = projectFolder(io, dir);
      io.out(`${tx('Setting up ProjectBrain for "{name}" ({dir})', { name: basename(root), dir: root })}\n\n`);

      // 1. The project's database: accepted, continued, started over or new.
      await askAboutForeignProject(io, root);
      if (person && !opts.yes && foreignProject(root) === null) await askAboutEarlierWork(io, root);
      const { ctx, result } = initProject(root);
      try {
        registerQuietly(io, ctx, false);
        io.out(`OK  ${tx('Project scanned; its records are in {path} (only on this computer, kept out of git)', { path: result.database })}\n`);
        io.out(`${formatStack(result.stack).slice(1).join('\n')}\n\n`);

        // 2. The agents.
        const picked = AGENTS.filter((a) => opts[a]);
        const agents = picked.length > 0 ? picked : (io.agentTools?.found(root) ?? []);
        let connected = false;
        if (agents.length === 0) {
          io.out(`${tx('No coding agent was found on this computer (Claude Code, Codex, Gemini CLI). Install one, start it once and run "projectbrain setup" again.')}\n`);
        } else {
          const plan = planInstall(io, ctx, { agents, hook: agents.includes('claude'), instructions: false });
          const lines = describePlan(plan, agents);
          io.out(`${tx('Agents: {names}', { names: agents.map((a) => AGENT_NAMES[a]).join(', ') })}\n`);
          if (lines.length === 0) connected = true;
          else {
            io.out(`${tx('To connect them, this changes:')}\n${lines.map((l) => `  - ${l}`).join('\n')}\n`);
            if (opts.yes || (await askYesNo(io, tx('Connect them? [Y/n]'), true))) {
              connected = carryOut(io, plan, root);
              recordIntegration(ctx, 'cli:user', { action: 'install', agents, hook: agents.includes('claude'), instructions: false });
              if (!connected) setExitCode(EXIT.error);
            } else io.out(`${tx('Not connected. Run "projectbrain setup" again when you want to.')}\n`);
          }
          if (agents.includes('claude') && plan.claude === null) {
            io.out(`\n${tx('Claude Code\'s program was not found, so one step is left for you.')}${registerByHand(ctx)}`);
            connected = false;
          }
        }

        // 3. What to do next.
        if (connected) {
          io.out(`\nOK  ${tx('Connected. Open a new agent session in this folder; sessions that are already open do not see ProjectBrain yet.')}\n`);
          const trust = agents.filter((a) => a !== 'claude').map((a) => AGENT_NAMES[a]);
          if (trust.length > 0) io.out(`    ${tx('{names}: trust this folder when it asks. The file holds paths on this computer, so keep it out of git if others use the repository.', { names: trust.join(', ') })}\n`);
          io.out(`    ${tx('There say what you need, as always. In a new project the agent first adds the open work to ProjectBrain by itself.')}\n`);
        }
      } finally {
        ctx.close();
      }

      if (!person || opts.yes || !opts.open) return;
      io.out('\n');
      if (!(await askYesNo(io, tx('Open the dashboard now? [Y/n]'), true))) {
        io.out(`${tx('Open it any time with: projectbrain ui')}\n`);
        return;
      }
      try {
        await runDashboard(io, { port: DEFAULT_UI_PORT, open: true }, program.version() ?? '', waitForStop);
      } catch (err) {
        if (!(err instanceof PbError)) throw err;
        // The port is taken, nearly always by the person's own dashboard; it already shows this project.
        io.out(`${tx('Port {port} is in use, probably by your dashboard, which also shows this project: http://127.0.0.1:{port}/', { port: DEFAULT_UI_PORT })}\n`);
      }
    });
}
