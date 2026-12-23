import { parse as parseToml } from 'smol-toml';
import { PbError, msg } from '@projectbrain/shared';

/**
 * Pure helpers for `projectbrain agents install/uninstall`. They compute new file contents;
 * the CLI shows the diff, asks for confirmation and writes. Nothing here touches the disk.
 */

export const AGENTS = ['claude', 'codex', 'gemini'] as const;
export type AgentName = (typeof AGENTS)[number];

export const INSTRUCTION_FILES: Record<AgentName, string> = {
  claude: 'CLAUDE.md',
  codex: 'AGENTS.md',
  gemini: 'GEMINI.md',
};

export const SECTION_START = '<!-- projectbrain:start (managed by `projectbrain agents`; edits inside are overwritten) -->';
export const SECTION_END = '<!-- projectbrain:end -->';
const START_RE = /<!-- projectbrain:start[^>]*-->/;
const END_RE = /<!-- projectbrain:end -->/;

/** A project name safe to put inside Markdown code and a TOML string. */
export const safeProjectName = (name: string): string => name.replace(/[`"\\\r\n]+/g, '').slice(0, 100) || 'project';

export function instructionSection(projectName?: string): string {
  const project = projectName === undefined ? [] : [
    `This repository is the ProjectBrain project \`${safeProjectName(projectName)}\`. Pass \`project: "${safeProjectName(projectName)}"\` in every ProjectBrain tool call. If a tool answers PROJECT_MISMATCH, stop using it and tell the person: that server belongs to another project.`,
    '',
  ];
  return [
    SECTION_START,
    '## ProjectBrain',
    '',
    'This repository keeps shared project memory in ProjectBrain (MCP server `projectbrain`).',
    '',
    ...project,
    '- Before starting work, call `pb_get_context`; pass `task_id` when you work on a task. Follow every rule marked MANDATORY.',
    '- Entries marked stale may be outdated: check them against the source before relying on them.',
    '- Use `pb_task` to start, update and finish tasks. Pass `expected_version`; on a version conflict, re-read the task instead of overwriting.',
    '- Record architecture decisions with `pb_decision` (action `propose`) and new rules with `pb_request_approval`. They stay inactive until a person approves them in a terminal; you cannot approve anything.',
    '- When the project\'s plan is kept as phases in ProjectBrain, report starting, finishing or adding a phase with `pb_request_approval` (type `phase`); it changes once a person approves it.',
    '- Record unresolved questions with `pb_question`, and leave a handoff note (`pb_task` with `note`) when you stop, so the next session can continue.',
    SECTION_END,
  ].join('\n');
}

/** Inserts or replaces the managed section. Returns the new file content. */
export function upsertSection(content: string | null, section = instructionSection()): string {
  if (content === null || content.trim() === '') return `${section}\n`;
  const start = START_RE.exec(content);
  const end = END_RE.exec(content);
  if (start && end && end.index > start.index) {
    return `${content.slice(0, start.index)}${section}${content.slice(end.index + end[0].length)}`;
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  return `${content.replace(/\s*$/, '')}${eol}${eol}${section.replace(/\n/g, eol)}${eol}`;
}

/** Removes the managed section. `content` is null when nothing but the section remained. */
export function removeSection(content: string): { content: string | null; removed: boolean } {
  const start = START_RE.exec(content);
  const end = END_RE.exec(content);
  if (!start || !end || end.index < start.index) return { content, removed: false };
  const rest = `${content.slice(0, start.index).replace(/\s*$/, '')}${content.slice(end.index + end[0].length).replace(/^\s*/, '\n')}`;
  return { content: rest.trim() === '' ? null : `${rest.replace(/\s*$/, '')}\n`, removed: true };
}

/** Marks the hook as ours whatever folder the CLI lives in; `context` accepts and ignores it. */
export const HOOK_MARKER = '--hook projectbrain';

/** A command that works in cmd, PowerShell and POSIX shells. */
export function hookCommand(cliBinPath: string): string {
  return `node "${cliBinPath.replace(/\\/g, '/')}" context --brief ${HOOK_MARKER}`;
}

/** Recognizes our hook by its marker; hooks written before the marker existed are matched by path. */
export function isOurHook(command: unknown): boolean {
  if (typeof command !== 'string' || !command.includes('context --brief')) return false;
  return command.includes(HOOK_MARKER) || /projectbrain/i.test(command);
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Adds a SessionStart hook to a Claude Code settings object (idempotent). The hook's stdout is
 * added to Claude's context at session start, resume, /clear and after compaction.
 */
export function addSessionHook(settings: unknown, command: string): Json {
  const base: Json = isObj(settings) ? structuredClone(settings) : {};
  const cleaned = removeSessionHooks(base).settings;
  const hooks: Json = isObj(cleaned.hooks) ? cleaned.hooks : {};
  const sessionStart = Array.isArray(hooks.SessionStart) ? hooks.SessionStart : [];
  sessionStart.push({ matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command }] });
  return { ...cleaned, hooks: { ...hooks, SessionStart: sessionStart } };
}

/** Removes only hooks that ProjectBrain added; everything else is kept as it was. */
export function removeSessionHooks(settings: unknown): { settings: Json; removed: number } {
  const base: Json = isObj(settings) ? structuredClone(settings) : {};
  if (!isObj(base.hooks) || !Array.isArray(base.hooks.SessionStart)) return { settings: base, removed: 0 };
  let removed = 0;
  const groups = (base.hooks.SessionStart as unknown[])
    .map((g) => {
      if (!isObj(g) || !Array.isArray(g.hooks)) return g;
      const kept = g.hooks.filter((h) => !(isObj(h) && isOurHook(h.command)));
      removed += g.hooks.length - kept.length;
      return kept.length === 0 ? null : { ...g, hooks: kept };
    })
    .filter((g) => g !== null);
  const hooks: Json = { ...base.hooks };
  if (groups.length > 0) hooks.SessionStart = groups;
  else delete hooks.SessionStart;
  const out: Json = { ...base, hooks };
  if (Object.keys(hooks).length === 0) delete out.hooks;
  return { settings: out, removed };
}

// ---------------------------------------------------------------------------
// Codex: a project-scoped server in <repo>/.codex/config.toml, so a Codex session sees only
// the ProjectBrain server of the repository it works in. Codex reads that file only for
// projects you trust.
// ---------------------------------------------------------------------------

export const CODEX_CONFIG = '.codex/config.toml';
export const TOML_START = '# projectbrain:start (managed by `projectbrain agents`; edits inside are overwritten)';
export const TOML_END = '# projectbrain:end';

/** TOML basic string; JSON string escapes are a subset TOML accepts. */
const tomlString = (s: string) => JSON.stringify(s);

/**
 * `home` is a PROJECTBRAIN_HOME the person set: agent clients often start servers without passing
 * on such variables, and the server would then not know which projects are the person's.
 */
const homeArgs = (home: string | undefined): string[] => (home === undefined ? [] : ['--home', home.replace(/\\/g, '/')]);

export function codexServerBlock(cliBinPath: string, root: string, home?: string): string {
  const args = [cliBinPath.replace(/\\/g, '/'), 'mcp', '--root', root.replace(/\\/g, '/'), ...homeArgs(home), '--agent', 'codex'];
  return [TOML_START, '[mcp_servers.projectbrain]', 'command = "node"', `args = [${args.map(tomlString).join(', ')}]`, TOML_END].join('\n');
}

function markedRange(content: string): { start: number; end: number } | null {
  const start = content.indexOf(TOML_START);
  const endAt = content.indexOf(TOML_END, start + 1);
  if (start < 0 || endAt < 0) return null;
  return { start, end: endAt + TOML_END.length };
}

function parseTomlOrThrow(content: string, afterChange: boolean): Record<string, unknown> {
  try {
    return parseToml(content) as Record<string, unknown>;
  } catch (err) {
    throw new PbError('VALIDATION', (() => {
      const params = { file: CODEX_CONFIG, reason: err instanceof Error ? (err.message.split('\n')[0] ?? '') : String(err) };
      return afterChange
        ? msg('{file} would not be valid TOML after the change ({reason}); nothing was changed', params)
        : msg('{file} is not valid TOML ({reason}); nothing was changed', params);
    })());
  }
}

/** Adds or replaces the managed block. Refuses when the result would not be valid TOML. */
export function upsertCodexConfig(content: string | null, block: string): string {
  const current = content ?? '';
  const range = markedRange(current);
  const outside = range ? current.slice(0, range.start) + current.slice(range.end) : current;
  const servers = parseTomlOrThrow(outside, false).mcp_servers;
  if (servers !== null && typeof servers === 'object' && 'projectbrain' in servers) {
    throw new PbError('VALIDATION', msg('{file} already defines [mcp_servers.projectbrain] outside the ProjectBrain markers; remove it or edit it by hand. Nothing was changed.', { file: CODEX_CONFIG }));
  }
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const blockEol = block.replace(/\n/g, eol);
  const next = range
    ? `${current.slice(0, range.start)}${blockEol}${current.slice(range.end)}`
    : current.trim() === ''
      ? `${blockEol}${eol}`
      : `${current.replace(/\s*$/, '')}${eol}${eol}${blockEol}${eol}`;
  parseTomlOrThrow(next, true);
  return next;
}

/** Removes the managed block. `content` is null when nothing else was in the file. */
export function removeCodexConfig(content: string): { content: string | null; removed: boolean } {
  const range = markedRange(content);
  if (range === null) return { content, removed: false };
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const rest = `${content.slice(0, range.start).replace(/\s*$/, '')}${content.slice(range.end).replace(/^\s*/, eol)}`;
  return { content: rest.trim() === '' ? null : `${rest.replace(/\s*$/, '')}${eol}`, removed: true };
}

// ---------------------------------------------------------------------------
// Gemini CLI: the same, in <repo>/.gemini/settings.json. Gemini CLI reads it only for trusted folders.
// ---------------------------------------------------------------------------

export const GEMINI_CONFIG = '.gemini/settings.json';

const geminiServer = (cliBinPath: string, root: string, home?: string): Json => ({
  command: 'node',
  args: [cliBinPath.replace(/\\/g, '/'), 'mcp', '--root', root.replace(/\\/g, '/'), ...homeArgs(home), '--agent', 'gemini-cli'],
});

/** An entry `agents install` wrote: our server for Gemini CLI, whatever copy or folder it names. */
const isOurGeminiServer = (v: unknown): boolean => isObj(v) && Array.isArray(v.args) && v.args.includes('mcp') && v.args.at(-1) === 'gemini-cli';

/** Adds or refreshes the server; everything else in the settings stays. Refuses to replace a server someone else defined. */
export function addGeminiServer(settings: unknown, cliBinPath: string, root: string, home?: string): Json {
  const base: Json = isObj(settings) ? structuredClone(settings) : {};
  const servers: Json = isObj(base.mcpServers) ? base.mcpServers : {};
  if ('projectbrain' in servers && !isOurGeminiServer(servers.projectbrain)) {
    throw new PbError('VALIDATION', msg('{file} already defines an MCP server named "projectbrain" that ProjectBrain did not write; remove it or edit it by hand. Nothing was changed.', { file: GEMINI_CONFIG }));
  }
  return { ...base, mcpServers: { ...servers, projectbrain: geminiServer(cliBinPath, root, home) } };
}

/** Removes the server `addGeminiServer` wrote, and `mcpServers` when it was the only one. */
export function removeGeminiServer(settings: unknown): { settings: Json; removed: boolean } {
  const base: Json = isObj(settings) ? structuredClone(settings) : {};
  if (!isObj(base.mcpServers) || !isOurGeminiServer(base.mcpServers.projectbrain)) return { settings: base, removed: false };
  const { projectbrain: _ours, ...servers } = base.mcpServers;
  if (Object.keys(servers).length > 0) return { settings: { ...base, mcpServers: servers }, removed: true };
  const { mcpServers: _none, ...rest } = base;
  return { settings: rest, removed: true };
}

/** The arguments after `claude` that register the server for the folder Claude Code runs in. */
export function claudeAddArgs(cliBinPath: string, root: string, home?: string): string[] {
  const slashes = (p: string) => p.replace(/\\/g, '/');
  return ['mcp', 'add', '--transport', 'stdio', '--scope', 'local', 'projectbrain', '--', 'node', slashes(cliBinPath), 'mcp', '--root', slashes(root), ...homeArgs(home), '--agent', 'claude-code'];
}

/** The arguments after `claude` that remove it again. */
export const CLAUDE_REMOVE_ARGS = ['mcp', 'remove', '--scope', 'local', 'projectbrain'];

/** What registers the MCP server with each agent, as text for a person who does it by hand. */
export function mcpRegistration(agent: AgentName, cliBinPath: string, root: string, home?: string): string[] {
  const bin = cliBinPath.replace(/\\/g, '/');
  const repo = root.replace(/\\/g, '/');
  switch (agent) {
    case 'claude':
      return [
        '# Claude Code (local scope: only you, only this project)',
        `claude mcp add --transport stdio --scope local projectbrain -- node "${bin}" mcp --root "${repo}"${home === undefined ? '' : ` --home "${home.replace(/\\/g, '/')}"`} --agent claude-code`,
      ];
    case 'codex':
      return [
        `# Codex (project scope): \`projectbrain agents install --codex\` writes this to ${CODEX_CONFIG} in this repository.`,
        '# Codex reads it only when you trust the project. Do not use the global "codex mcp add": every Codex session would see this project.',
        codexServerBlock(bin, repo, home),
      ];
    case 'gemini':
      return [
        `# Gemini CLI (project scope): \`projectbrain agents install --gemini\` writes this to ${GEMINI_CONFIG} in this repository.`,
        '# Gemini CLI reads it only when you trust the folder.',
        JSON.stringify({ mcpServers: { projectbrain: geminiServer(bin, repo, home) } }, null, 2),
      ];
  }
}

/**
 * The ProjectBrain entry points this repository's Codex block and Claude Code SessionStart hook
 * start, so `agents doctor` can tell when they run another copy than the person's CLI.
 */
export function installedBins(codexConfig: string | null, settings: unknown): { codex: string | null; hook: string | null } {
  let codex: string | null = null;
  if (codexConfig !== null) {
    const start = codexConfig.indexOf(TOML_START);
    const end = codexConfig.indexOf(TOML_END);
    if (start >= 0 && end > start) codex = /args\s*=\s*\[\s*"([^"]+)"/.exec(codexConfig.slice(start, end))?.[1] ?? null;
  }
  let hook: string | null = null;
  if (isObj(settings) && isObj(settings.hooks) && Array.isArray(settings.hooks.SessionStart)) {
    for (const g of settings.hooks.SessionStart as unknown[]) {
      if (!isObj(g) || !Array.isArray(g.hooks)) continue;
      for (const h of g.hooks) if (isObj(h) && isOurHook(h.command)) hook ??= /node\s+"([^"]+)"/.exec(String(h.command))?.[1] ?? null;
    }
  }
  return { codex, hook };
}
