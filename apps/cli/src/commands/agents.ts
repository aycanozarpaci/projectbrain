import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { Command } from 'commander';
import {
  addGeminiServer,
  addSessionHook,
  AGENTS,
  checkClaudeRegistration,
  CLAUDE_LOCAL_SETTINGS,
  claudeConfigFile,
  claudeRegistrations,
  readClaudeConfig,
  CODEX_CONFIG,
  codexServerBlock,
  customHome,
  GEMINI_CONFIG,
  hookCommand,
  instructionSection,
  INSTRUCTION_FILES,
  installedBins,
  mcpRegistration,
  missingClaudeRegistrations,
  recordIntegration,
  samePath,
  removeCodexConfig,
  removeGeminiServer,
  removeSection,
  removeSessionHooks,
  upsertCodexConfig,
  upsertSection,
  type AgentName,
  type ClaudeRegistrationReport,
  type ClaudeSpelling,
  type ProjectContext,
} from '@projectbrain/core';
import { PbError } from '@projectbrain/shared';
import type { ClaudeCommand } from '../agent-tools.js';
import { emit, EXIT, resolveFrom } from '../common.js';
import { translateText, tx } from '../i18n.js';
import type { Io } from '../io.js';
import { askYesNo, withProject } from './shared-options.js';

/** The CLI entry point, used in hook commands and MCP registrations. */
export const CLI_BIN = fileURLToPath(new URL('../bin.js', import.meta.url));

/**
 * Agent setup stores the path of the running CLI. Under `npx` that path is npm's temporary cache,
 * which npm may clear at any time; agents would then fail to start the server. Refuse there.
 */
export function assertLastingInstall(bin: string): void {
  if (/[\\/]_npx[\\/]/.test(bin)) {
    throw new PbError('VALIDATION', tx('this ProjectBrain runs from npx\'s temporary cache ({bin}); agents set up from it stop working when npm clears that cache. Install ProjectBrain globally with npm first, then run this command again.', { bin: bin.replace(/\\/g, '/') }));
  }
}

interface AgentsOptions {
  claude?: boolean;
  codex?: boolean;
  gemini?: boolean;
  hook?: boolean;
  /** false with --no-instructions: CLAUDE.md, AGENTS.md and GEMINI.md are left untouched. */
  instructions?: boolean;
  yes?: boolean;
  dryRun?: boolean;
}

/** A planned file change: null content means delete the file. */
interface Change {
  path: string;
  before: string | null;
  after: string | null;
}

function chosenAgents(opts: AgentsOptions, defaultAll: boolean): AgentName[] {
  const chosen = AGENTS.filter((a) => opts[a]);
  if (chosen.length > 0) return chosen;
  if (defaultAll) return [...AGENTS];
  throw new PbError('VALIDATION', tx('choose at least one agent: --claude, --codex and/or --gemini'));
}

function read(root: string, rel: string): string | null {
  const p = join(root, rel);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}

function readSettings(root: string, rel = CLAUDE_LOCAL_SETTINGS): { text: string | null; json: unknown } {
  const text = read(root, rel);
  if (text === null || text.trim() === '') return { text, json: {} };
  try {
    return { text, json: JSON.parse(text) };
  } catch {
    throw new PbError('VALIDATION', tx('{file} is not valid JSON; fix it first, nothing was changed', { file: rel }));
  }
}

/**
 * Refuses a change that a link would lead out of the repository: a cloned repository could link
 * .codex/config.toml to the person's own settings. Links inside it (CLAUDE.md to AGENTS.md) are fine.
 */
function assertInsideRepository(root: string, changes: Change[]): void {
  const real = realpathSync.native(root);
  for (const c of changes) {
    if (c.before === c.after) continue;
    let at = root;
    for (const part of c.path.split('/')) {
      at = join(at, part);
      if (lstatSync(at, { throwIfNoEntry: false }) === undefined) break;
      let rel: string | null;
      try {
        rel = relative(real, realpathSync.native(at));
      } catch {
        rel = null; // a link to something that does not exist: writing would create it there
      }
      if (rel === null || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new PbError('VALIDATION', tx('{file} is a link that leads out of this project; ProjectBrain changes only files inside it. Replace the link with a real file or folder, then run this again. Nothing was changed.', { file: relative(root, at).replace(/\\/g, '/') }));
      }
    }
  }
}

/** Registrations Claude Code itself has to add or remove, one per spelling of the folder. */
interface ClaudeStep {
  command: ClaudeCommand;
  add: ClaudeSpelling[];
  remove: string[];
}

/** Everything an install or uninstall does; shown to the person before any of it happens. */
export interface AgentPlan {
  changes: Change[];
  claude: ClaudeStep | null;
}

export const changedFiles = (plan: AgentPlan): string[] => plan.changes.filter((c) => c.before !== c.after).map((c) => c.path);
const stepCount = (plan: AgentPlan): number => (plan.claude === null ? 0 : plan.claude.add.length + plan.claude.remove.length);

/** What has to be registered with Claude Code, or null when that has to be done by hand. */
function claudeStep(io: Io, root: string): ClaudeStep | null {
  const command = io.agentTools?.claude(root) ?? null;
  if (command === null) return null;
  const config = readClaudeConfig(claudeConfigFile());
  // A file Claude Code cannot read either is for the person to look at; a missing one it creates.
  if (!config.ok && config.reason === 'invalid') return null;
  return { command, add: missingClaudeRegistrations(config.ok ? config.json : {}, root, CLI_BIN), remove: [] };
}

function describe(changes: Change[]): string[] {
  const out: string[] = [];
  for (const c of changes) {
    const kind = c.before === null ? tx('create') : c.after === null ? tx('delete') : tx('modify');
    out.push(`--- ${c.path} (${kind})`);
    const before = new Set((c.before ?? '').split(/\r?\n/));
    const after = new Set((c.after ?? '').split(/\r?\n/));
    for (const line of (c.before ?? '').split(/\r?\n/)) if (!after.has(line) && line.trim() !== '') out.push(`- ${line}`);
    for (const line of (c.after ?? '').split(/\r?\n/)) if (!before.has(line) && line.trim() !== '') out.push(`+ ${line}`);
    out.push('');
  }
  return out;
}

function describeSteps(plan: AgentPlan): string[] {
  if (stepCount(plan) === 0) return [];
  return [
    `--- ${tx('Claude Code: MCP servers for this folder only ({file})', { file: claudeConfigFile() })}`,
    ...plan.claude!.add.map((s) => `+ projectbrain: ${s.path}`),
    ...plan.claude!.remove.map((path) => `- projectbrain: ${path}`),
    '',
  ];
}

/** Carries out a plan the person agreed to. False when Claude Code refused a registration. */
export function carryOut(io: Io, plan: AgentPlan, root: string): boolean {
  const real = plan.changes.filter((c) => c.before !== c.after);
  assertInsideRepository(root, real);
  for (const c of real) {
    const p = join(root, c.path);
    if (c.after === null) rmSync(p, { force: true });
    else {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, c.after);
    }
  }
  if (real.length > 0) io.out(`${tx('Updated {files}.', { files: real.map((c) => c.path).join(', ') })}\n`);
  if (plan.claude === null) return true;

  const { command, add, remove } = plan.claude;
  const failed: string[] = [];
  const report = (path: string, r: { ok: boolean; output: string }, done: string) => {
    if (r.ok) io.out(`${done}\n`);
    else {
      failed.push(path);
      io.err(`${tx('Claude Code did not do it for "{path}": {reason}', { path, reason: r.output.split(/\r?\n/)[0] || '-' })}\n`);
    }
  };
  for (const { path, replace } of add) {
    if (replace) command.unregister(path);
    report(path, command.register(path, CLI_BIN, customHome()), tx('Registered with Claude Code for "{path}".', { path }));
  }
  for (const path of remove) report(path, command.unregister(path), tx('Removed from Claude Code for "{path}".', { path }));
  for (const { path } of add) if (failed.includes(path)) io.err(`${registerFromText(path).join('\n')}\n`);
  return failed.length === 0;
}

async function applyPlan(io: Io, plan: AgentPlan, opts: AgentsOptions, root: string): Promise<'done' | 'failed' | 'nothing' | 'declined'> {
  const real = plan.changes.filter((c) => c.before !== c.after);
  assertInsideRepository(root, real);
  const total = real.length + stepCount(plan);
  if (total === 0) {
    io.out(`${plan.changes.length === 0 && plan.claude === null ? tx('No files to change.') : tx('Nothing to change: everything is already up to date.')}\n`);
    return 'nothing';
  }
  io.out(`${[...describe(real), ...describeSteps(plan)].join('\n')}\n`);
  if (opts.dryRun) {
    io.out(`${tx('Dry run: nothing was written.')}\n`);
    return 'nothing';
  }
  if (!opts.yes) {
    if (!io.prompter.isInteractive()) {
      throw new PbError('NON_INTERACTIVE', tx('these changes edit files you own; confirm in an interactive terminal or pass --yes. Nothing was written.'));
    }
    if (!(await askYesNo(io, tx('Apply {n} change(s)? [y/N]', { n: total }), false))) {
      io.out(`${tx('Cancelled: nothing was written.')}\n`);
      return 'declined';
    }
  }
  return carryOut(io, plan, root) ? 'done' : 'failed';
}

export interface InstallChoice {
  agents: AgentName[];
  hook: boolean;
  instructions: boolean;
}

/** What `agents install` and `setup` would change for these agents. Reads only. */
export function planInstall(io: Io, ctx: ProjectContext, { agents, hook, instructions }: InstallChoice): AgentPlan {
  const changes: Change[] = instructions
    ? agents.map((a) => {
        const before = read(ctx.root, INSTRUCTION_FILES[a]);
        return { path: INSTRUCTION_FILES[a], before, after: upsertSection(before, instructionSection(ctx.projectName)) };
      })
    : [];
  if (agents.includes('codex')) {
    const before = read(ctx.root, CODEX_CONFIG);
    changes.push({ path: CODEX_CONFIG, before, after: upsertCodexConfig(before, codexServerBlock(CLI_BIN, ctx.root, customHome())) });
  }
  const json = (path: string, change: (settings: unknown) => unknown) => {
    const { text, json: settings } = readSettings(ctx.root, path);
    const after = change(settings);
    // A file that already says so keeps its own formatting.
    changes.push({ path, before: text, after: text !== null && isDeepStrictEqual(after, settings) ? text : `${JSON.stringify(after, null, 2)}\n` });
  };
  if (agents.includes('gemini')) json(GEMINI_CONFIG, (s) => addGeminiServer(s, CLI_BIN, ctx.root, customHome()));
  if (hook) json(CLAUDE_LOCAL_SETTINGS, (s) => addSessionHook(s, hookCommand(CLI_BIN)));
  assertInsideRepository(ctx.root, changes);
  return { changes, claude: agents.includes('claude') ? claudeStep(io, ctx.root) : null };
}

/** For Claude Code when its program was not found: the command, for the person to run. */
export const registerByHand = (ctx: ProjectContext): string => registrationText(ctx, ['claude']);

function registrationText(ctx: ProjectContext, shown: AgentName[]): string {
  return [
    '',
    tx('Register the MCP server for project "{name}" (only for this repository, so agents in other projects do not see it):', { name: ctx.projectName }),
    ...shown.flatMap((a) => ['', ...mcpRegistration(a, CLI_BIN, ctx.root, customHome())]),
    ...(shown.includes('claude') ? ['', tx('Then check with "projectbrain agents doctor": Claude Code keeps the server per exact path, and an editor may open this folder with another drive-letter case.')] : []),
    '',
  ].join('\n');
}

function readJson(file: string): { ok: true; json: unknown } | { ok: false; message: string } {
  const r = readClaudeConfig(file);
  if (r.ok) return r;
  return r.reason === 'missing'
    ? { ok: false, message: tx("Claude Code's settings file was not found ({file}). Is Claude Code installed and has it been started once?", { file }) }
    : { ok: false, message: tx("Claude Code's settings file is not valid JSON ({file}); nothing could be checked.", { file }) };
}

/** How to register from one exact spelling of the path. PowerShell may change the drive-letter case, cmd keeps it. */
function registerFromText(path: string, replace = false): string[] {
  const command = mcpRegistration('claude', CLI_BIN, path, customHome())[1] ?? '';
  const commands = replace ? ['claude mcp remove --scope local projectbrain', command] : [command];
  return process.platform === 'win32'
    ? [tx('Fix: in Command Prompt (cmd), which keeps the case you type:'), `  cd /d ${path.replace(/\//g, '\\')}`, ...commands.map((c) => `  ${c}`)]
    : [tx('Fix:'), `  cd "${path}"`, ...commands.map((c) => `  ${c}`)];
}

/** Which ProjectBrain this repository's Codex block and SessionStart hook start, against this CLI. */
interface CopyCheck {
  what: 'codex' | 'hook';
  bin: string;
  same: boolean;
}

function copyChecks(root: string): CopyCheck[] {
  let settings: unknown = {};
  try {
    settings = readSettings(root).json;
  } catch {
    // An unreadable settings file has no hook we could check; "agents install" reports it.
  }
  const bins = installedBins(read(root, CODEX_CONFIG), settings);
  const out: CopyCheck[] = [];
  const add = (what: CopyCheck['what'], bin: string | null) => {
    if (bin !== null) out.push({ what, bin, same: samePath(bin, CLI_BIN) });
  };
  add('codex', bins.codex);
  add('hook', bins.hook);
  return out;
}

function formatAgentsDoctor(r: ClaudeRegistrationReport, file: string, copies: CopyCheck[], commands: boolean): string {
  const out = [`Claude Code (${file})`];
  for (const f of r.findings) {
    out.push(`  ${f.level === 'ok' ? 'OK  ' : 'WARN'}  ${translateText(f.message)}`);
    if (commands && f.registerFrom !== undefined) out.push(...registerFromText(f.registerFrom, f.replace === true).map((l) => `        ${l}`));
  }
  if (copies.length > 0) {
    out.push('', tx('This repository'));
    for (const c of copies) {
      const name = c.what === 'codex' ? tx('Codex ({file})', { file: CODEX_CONFIG }) : tx('Claude Code SessionStart hook ({file})', { file: CLAUDE_LOCAL_SETTINGS });
      if (c.same) out.push(`  OK    ${tx('{name} starts this ProjectBrain.', { name })}`);
      else {
        out.push(`  WARN  ${tx('{name} starts another ProjectBrain copy ({bin}) than this command ({cli}); an update would reach only one of them.', { name, bin: c.bin, cli: CLI_BIN.replace(/\\/g, '/') })}`);
        out.push(`        ${tx('Fix:')} projectbrain agents install ${c.what === 'codex' ? '--codex' : '--claude --hook'} --no-instructions`);
      }
    }
  }
  if (commands && r.findings.some((f) => f.registerFrom !== undefined)) out.push('', tx('Claude Code loads MCP servers when a session starts: start a new session after the fix.'));
  return `${out.join('\n')}\n`;
}

export function registerAgentCommands(program: Command, io: Io, setExitCode: (code: number) => void): void {
  const agents = program.command('agents').description('connect coding agents to ProjectBrain (opt-in; edits files only after confirmation)');

  agents
    .command('install')
    .description('register the ProjectBrain server with your agents for this repository; add a section to CLAUDE.md / AGENTS.md / GEMINI.md, optionally a Claude Code SessionStart hook')
    .option('--claude', 'Claude Code (CLAUDE.md and the server, added with "claude mcp add")')
    .option('--codex', `Codex (AGENTS.md and [mcp_servers.projectbrain] in ${CODEX_CONFIG})`)
    .option('--gemini', `Gemini CLI (GEMINI.md and the server in ${GEMINI_CONFIG})`)
    .option('--hook', `with --claude: add a SessionStart hook to ${CLAUDE_LOCAL_SETTINGS} (personal, not committed)`)
    .option('--no-instructions', 'leave CLAUDE.md, AGENTS.md and GEMINI.md untouched; agents then learn about ProjectBrain from the MCP server itself (and the hook)')
    .option('--dry-run', 'show the changes without writing')
    .option('--yes', 'apply without asking')
    .action((opts: AgentsOptions) =>
      withProject(io, async (ctx) => {
        const chosen = chosenAgents(opts, false);
        assertLastingInstall(CLI_BIN);
        if (opts.hook && !chosen.includes('claude')) throw new PbError('VALIDATION', tx('--hook works only together with --claude'));
        const instructions = opts.instructions !== false;
        const plan = planInstall(io, ctx, { agents: chosen, hook: opts.hook ?? false, instructions });
        if (!instructions) {
          const left = chosen.map((a) => INSTRUCTION_FILES[a]).filter((f) => /projectbrain:start/.test(read(ctx.root, f) ?? ''));
          const still = left.length === 0 ? '' : left.length === 1
            ? tx('{files} still holds a ProjectBrain section from an earlier install; "agents uninstall" removes it.', { files: left.join(', ') })
            : tx('{files} still hold a ProjectBrain section from an earlier install; "agents uninstall" removes it.', { files: left.join(', ') });
          io.out(`${tx('Instruction files are left untouched (--no-instructions).')}${still ? ` ${still}` : ''}\n`);
        }
        const outcome = await applyPlan(io, plan, opts, ctx.root);
        if (outcome === 'declined') return;
        if (outcome === 'done' || outcome === 'failed') recordIntegration(ctx, 'cli:user', { action: 'install', agents: chosen, hook: opts.hook ?? false, instructions });
        if (outcome === 'failed') setExitCode(EXIT.error);
        if (chosen.includes('codex')) {
          io.out(`\n${tx('Codex reads {file} only for trusted projects. It holds paths on this machine: keep it out of git if others use the repository.', { file: CODEX_CONFIG })}\n`);
        }
        if (chosen.includes('gemini')) {
          io.out(`\n${tx('Gemini CLI reads {file} only for trusted folders. It holds paths on this machine: keep it out of git if others use the repository.', { file: GEMINI_CONFIG })}\n`);
        }
        if (chosen.includes('claude')) io.out(plan.claude === null ? registerByHand(ctx) : outcome === 'done' ? `\n${tx('Agents load MCP servers when a session starts: open a new session in this folder.')}\n` : '');
      }),
    );

  agents
    .command('uninstall')
    .description('remove exactly what "agents install" added')
    .option('--claude', 'Claude Code (CLAUDE.md, the SessionStart hook and the server)')
    .option('--codex', `Codex (AGENTS.md and the server in ${CODEX_CONFIG})`)
    .option('--gemini', `Gemini CLI (GEMINI.md and the server in ${GEMINI_CONFIG})`)
    .option('--dry-run', 'show the changes without writing')
    .option('--yes', 'apply without asking')
    .action((opts: AgentsOptions) =>
      withProject(io, async (ctx) => {
        const chosen = chosenAgents(opts, true);
        const changes: Change[] = [];
        for (const a of chosen) {
          const before = read(ctx.root, INSTRUCTION_FILES[a]);
          if (before !== null) changes.push({ path: INSTRUCTION_FILES[a], before, after: removeSection(before).content });
        }
        if (chosen.includes('codex')) {
          const before = read(ctx.root, CODEX_CONFIG);
          if (before !== null) {
            const { content, removed } = removeCodexConfig(before);
            if (removed) changes.push({ path: CODEX_CONFIG, before, after: content });
          }
        }
        if (chosen.includes('claude')) {
          const { text, json } = readSettings(ctx.root);
          if (text !== null) {
            const { settings, removed } = removeSessionHooks(json);
            if (removed > 0) changes.push({ path: CLAUDE_LOCAL_SETTINGS, before: text, after: `${JSON.stringify(settings, null, 2)}\n` });
          }
        }
        if (chosen.includes('gemini')) {
          const { text, json } = readSettings(ctx.root, GEMINI_CONFIG);
          const { settings, removed } = removeGeminiServer(json);
          if (removed) changes.push({ path: GEMINI_CONFIG, before: text, after: Object.keys(settings).length === 0 ? null : `${JSON.stringify(settings, null, 2)}\n` });
        }
        const step = chosen.includes('claude') ? claudeStep(io, ctx.root) : null;
        const config = readClaudeConfig(claudeConfigFile());
        const claude = step === null ? null : { ...step, add: [], remove: config.ok ? claudeRegistrations(config.json, ctx.root) : [] };
        const outcome = await applyPlan(io, { changes, claude }, opts, ctx.root);
        if (outcome === 'done' || outcome === 'failed') recordIntegration(ctx, 'cli:user', { action: 'uninstall', agents: chosen });
        if (outcome === 'failed') setExitCode(EXIT.error);
        if (chosen.includes('claude') && claude === null) io.out(`${tx('Claude Code\'s program was not found, so its registration stays. Remove it in this repository with: claude mcp remove --scope local projectbrain')}\n`);
      }),
    );

  agents
    .command('doctor')
    .description("check that Claude Code loads the ProjectBrain server in this repository (reads Claude Code's ~/.claude.json); in a terminal it offers to fix what it finds")
    .option('--claude-config <file>', "Claude Code's settings file (default: ~/.claude.json, or .claude.json in CLAUDE_CONFIG_DIR)")
    .option('--json', 'machine-readable output')
    .action((opts: { claudeConfig?: string; json?: boolean }) =>
      withProject(io, async (ctx) => {
        const file = opts.claudeConfig ? resolveFrom(io, opts.claudeConfig) : claudeConfigFile();
        const loaded = readJson(file);
        const check = (r: ReturnType<typeof readJson>) =>
          r.ok ? checkClaudeRegistration(r.json, ctx.root, CLI_BIN) : { entries: [], userScope: false, findings: [{ level: 'warn' as const, message: r.message }] };
        const report = check(loaded);
        const copies = copyChecks(ctx.root);
        // Only a person at a terminal is asked, and only about the file Claude Code really uses.
        const canFix = !opts.json && opts.claudeConfig === undefined && io.prompter.isInteractive() && report.findings.some((f) => f.registerFrom !== undefined);
        const step = canFix ? claudeStep(io, ctx.root) : null;
        emit(io, opts.json, { file, ...report, copies }, (r) => formatAgentsDoctor(r, file, copies, step === null));
        if (step === null) return;
        assertLastingInstall(CLI_BIN);
        io.out('\n');
        if (!(await askYesNo(io, tx('Register ProjectBrain with Claude Code for this folder now? [Y/n]'), true))) return;
        if (!carryOut(io, { changes: [], claude: step }, ctx.root)) setExitCode(EXIT.error);
        else io.out(`\n${tx('Agents load MCP servers when a session starts: open a new session in this folder.')}\n`);
      }),
    );

  agents
    .command('register')
    .description('print the commands that register the MCP server with each agent')
    .option('--claude', 'Claude Code')
    .option('--codex', 'Codex')
    .option('--gemini', 'Gemini CLI')
    .action((opts: AgentsOptions) =>
      withProject(io, (ctx) => {
        assertLastingInstall(CLI_BIN);
        io.out(registrationText(ctx, chosenAgents(opts, true)));
      }),
    );
}
