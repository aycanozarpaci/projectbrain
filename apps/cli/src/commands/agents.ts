import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import {
  addSessionHook,
  AGENTS,
  checkClaudeRegistration,
  CLAUDE_LOCAL_SETTINGS,
  claudeConfigFile,
  readClaudeConfig,
  CODEX_CONFIG,
  codexServerBlock,
  customHome,
  hookCommand,
  instructionSection,
  INSTRUCTION_FILES,
  installedBins,
  mcpRegistration,
  recordIntegration,
  samePath,
  removeCodexConfig,
  removeSection,
  removeSessionHooks,
  upsertCodexConfig,
  upsertSection,
  type AgentName,
  type ClaudeRegistrationReport,
  type ProjectContext,
} from '@projectbrain/core';
import { PbError } from '@projectbrain/shared';
import { emit, resolveFrom } from '../common.js';
import { translateText, tx } from '../i18n.js';
import type { Io } from '../io.js';
import { withProject } from './shared-options.js';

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

function readSettings(root: string): { text: string | null; json: unknown } {
  const text = read(root, CLAUDE_LOCAL_SETTINGS);
  if (text === null || text.trim() === '') return { text, json: {} };
  try {
    return { text, json: JSON.parse(text) };
  } catch {
    throw new PbError('VALIDATION', tx('{file} is not valid JSON; fix it first, nothing was changed', { file: CLAUDE_LOCAL_SETTINGS }));
  }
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

async function applyChanges(io: Io, changes: Change[], opts: AgentsOptions, root: string): Promise<boolean> {
  const real = changes.filter((c) => c.before !== c.after);
  if (real.length === 0) {
    io.out(`${changes.length === 0 ? tx('No files to change.') : tx('Nothing to change: everything is already up to date.')}\n`);
    return false;
  }
  io.out(`${describe(real).join('\n')}\n`);
  if (opts.dryRun) {
    io.out(`${tx('Dry run: nothing was written.')}\n`);
    return false;
  }
  if (!opts.yes) {
    if (!io.prompter.isInteractive()) {
      throw new PbError('NON_INTERACTIVE', tx('these changes edit files you own; confirm in an interactive terminal or pass --yes. Nothing was written.'));
    }
    const answer = await io.prompter.ask(`${tx('Apply {n} change(s)? [y/N]', { n: real.length })} `);
    if (!new RegExp(`^(y(es)?|${tx('y(es)?')})$`, 'i').test(answer.trim())) {
      io.out(`${tx('Cancelled: nothing was written.')}\n`);
      return false;
    }
  }
  for (const c of real) {
    const p = join(root, c.path);
    if (c.after === null) rmSync(p, { force: true });
    else {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, c.after);
    }
  }
  io.out(`${tx('Updated {files}.', { files: real.map((c) => c.path).join(', ') })}\n`);
  return true;
}

function registrationText(ctx: ProjectContext, agents: AgentName[], installed = false): string {
  const shown = installed ? agents.filter((a) => a !== 'codex') : agents;
  if (shown.length === 0) return '';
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

function formatAgentsDoctor(r: ClaudeRegistrationReport, file: string, copies: CopyCheck[]): string {
  const out = [`Claude Code (${file})`];
  for (const f of r.findings) {
    out.push(`  ${f.level === 'ok' ? 'OK  ' : 'WARN'}  ${translateText(f.message)}`);
    if (f.registerFrom !== undefined) out.push(...registerFromText(f.registerFrom, f.replace === true).map((l) => `        ${l}`));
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
  if (r.findings.some((f) => f.registerFrom !== undefined)) out.push('', tx('Claude Code loads MCP servers when a session starts: start a new session after the fix.'));
  return `${out.join('\n')}\n`;
}

export function registerAgentCommands(program: Command, io: Io): void {
  const agents = program.command('agents').description('connect coding agents to ProjectBrain (opt-in; edits files only after confirmation)');

  agents
    .command('install')
    .description('add a ProjectBrain section to CLAUDE.md / AGENTS.md / GEMINI.md, the Codex project server, optionally a Claude Code SessionStart hook')
    .option('--claude', 'Claude Code (CLAUDE.md)')
    .option('--codex', `Codex (AGENTS.md and [mcp_servers.projectbrain] in ${CODEX_CONFIG})`)
    .option('--gemini', 'Gemini CLI (GEMINI.md)')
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
        const changes: Change[] = instructions
          ? chosen.map((a) => {
              const before = read(ctx.root, INSTRUCTION_FILES[a]);
              return { path: INSTRUCTION_FILES[a], before, after: upsertSection(before, instructionSection(ctx.projectName)) };
            })
          : [];
        if (chosen.includes('codex')) {
          const before = read(ctx.root, CODEX_CONFIG);
          changes.push({ path: CODEX_CONFIG, before, after: upsertCodexConfig(before, codexServerBlock(CLI_BIN, ctx.root, customHome())) });
        }
        if (opts.hook) {
          const { text, json } = readSettings(ctx.root);
          changes.push({ path: CLAUDE_LOCAL_SETTINGS, before: text, after: `${JSON.stringify(addSessionHook(json, hookCommand(CLI_BIN)), null, 2)}\n` });
        }
        if (!instructions) {
          const left = chosen.map((a) => INSTRUCTION_FILES[a]).filter((f) => /projectbrain:start/.test(read(ctx.root, f) ?? ''));
          const still = left.length === 0 ? '' : left.length === 1
            ? tx('{files} still holds a ProjectBrain section from an earlier install; "agents uninstall" removes it.', { files: left.join(', ') })
            : tx('{files} still hold a ProjectBrain section from an earlier install; "agents uninstall" removes it.', { files: left.join(', ') });
          io.out(`${tx('Instruction files are left untouched (--no-instructions).')}${still ? ` ${still}` : ''}\n`);
        }
        const applied = await applyChanges(io, changes, opts, ctx.root);
        if (applied) recordIntegration(ctx, 'cli:user', { action: 'install', agents: chosen, hook: opts.hook ?? false, instructions });
        if (chosen.includes('codex')) {
          io.out(`\n${tx('Codex reads {file} only for trusted projects. It holds paths on this machine: keep it out of git if others use the repository.', { file: CODEX_CONFIG })}\n`);
        }
        io.out(registrationText(ctx, chosen, true));
      }),
    );

  agents
    .command('uninstall')
    .description('remove exactly the sections and hooks that "agents install" added')
    .option('--claude', 'Claude Code (CLAUDE.md and the SessionStart hook)')
    .option('--codex', `Codex (AGENTS.md and the server in ${CODEX_CONFIG})`)
    .option('--gemini', 'Gemini CLI (GEMINI.md)')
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
        const applied = await applyChanges(io, changes, opts, ctx.root);
        if (applied) recordIntegration(ctx, 'cli:user', { action: 'uninstall', agents: chosen });
        io.out(`${tx('Other MCP registrations, if you added them, are removed with each agent\'s own command (e.g. "claude mcp remove projectbrain" in this repository).')}\n`);
      }),
    );

  agents
    .command('doctor')
    .description("check, read-only, that Claude Code loads the ProjectBrain server in this repository (reads Claude Code's ~/.claude.json)")
    .option('--claude-config <file>', "Claude Code's settings file (default: ~/.claude.json, or .claude.json in CLAUDE_CONFIG_DIR)")
    .option('--json', 'machine-readable output')
    .action((opts: { claudeConfig?: string; json?: boolean }) =>
      withProject(io, (ctx) => {
        const file = opts.claudeConfig ? resolveFrom(io, opts.claudeConfig) : claudeConfigFile();
        const loaded = readJson(file);
        const report = loaded.ok
          ? checkClaudeRegistration(loaded.json, ctx.root, CLI_BIN)
          : { entries: [], userScope: false, findings: [{ level: 'warn' as const, message: loaded.message }] };
        const copies = copyChecks(ctx.root);
        emit(io, opts.json, { file, ...report, copies }, (r) => formatAgentsDoctor(r, file, copies));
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
