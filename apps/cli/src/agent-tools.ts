import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { CLAUDE_REMOVE_ARGS, claudeAddArgs, claudeConfigFile, type AgentName } from '@projectbrain/core';

// Besides open-browser.ts the only place in ProjectBrain that starts a process (see the boundaries
// test). It starts one program, the person's installed Claude Code, for two commands: `claude mcp
// add` and `claude mcp remove` for the ProjectBrain server. There is no shell, so nothing in a
// folder name is interpreted, and programs inside the repository are never considered.

/** What happened when Claude Code was asked to change its registration. */
export interface ToolResult {
  ok: boolean;
  /** What Claude Code said, for the person when it failed. */
  output: string;
}

/** Claude Code's own command, for one folder; it stores the path with exactly the letters given here. */
export interface ClaudeCommand {
  register(path: string, cliBin: string, home: string | undefined): ToolResult;
  unregister(path: string): ToolResult;
}

export interface AgentTools {
  /** The agents that are installed for this person. */
  found(repoRoot: string): AgentName[];
  /** Null when Claude Code's program was not found; the person then gets the commands as text. */
  claude(repoRoot: string): ClaudeCommand | null;
}

const isFile = (p: string): boolean => {
  try {
    if (!statSync(p).isFile()) return false;
    if (process.platform !== 'win32') accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The folder itself when a link or another spelling leads to it. */
const realFolder = (dir: string): string => {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
};

/** Absolute folders of PATH outside the repository, so a program someone put into it is never run. */
export function programFolders(repoRoot: string, path = process.env.PATH ?? ''): string[] {
  const repo = realFolder(repoRoot);
  const inside = (dir: string) => {
    const rel = relative(repo, dir);
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };
  // Every folder on the way counts: one inside the repository may itself be a link to somewhere else.
  const outside = (dir: string): boolean => !inside(realFolder(dir)) && (dirname(dir) === dir || outside(dirname(dir)));
  const home = homedir();
  // Where installers put commands, for a terminal whose PATH does not have them (yet).
  const usual = [join(home, '.local', 'bin'), ...(process.platform === 'win32' ? (process.env.APPDATA ? [join(process.env.APPDATA, 'npm')] : []) : ['/usr/local/bin', '/opt/homebrew/bin'])];
  const dirs = [...path.split(delimiter).map((d) => d.replace(/^"(.*)"$/, '$1')), ...usual];
  return [...new Set(dirs)].filter((d) => isAbsolute(d) && outside(d));
}

/** The program and the arguments that come before Claude Code's own. */
export function findClaude(folders: string[], platform = process.platform): [string, string[]] | null {
  for (const dir of folders) {
    if (platform !== 'win32') {
      if (isFile(join(dir, 'claude'))) return [join(dir, 'claude'), []];
      continue;
    }
    // npm's claude.cmd only starts the program in this package; starting that directly needs no shell.
    const pkg = join(dir, 'node_modules', '@anthropic-ai', 'claude-code');
    for (const exe of [join(dir, 'claude.exe'), join(pkg, 'bin', 'claude.exe')]) if (isFile(exe)) return [exe, []];
    if (isFile(join(pkg, 'cli.js'))) return [process.execPath, [join(pkg, 'cli.js')]];
  }
  return null;
}

function runClaude([program, before]: [string, string[]], folders: string[], cwd: string, args: string[]): ToolResult {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const r = spawnSync(program, [...before, ...args], {
    cwd,
    env: { ...env, PATH: folders.join(delimiter), NoDefaultCurrentDirectoryInExePath: '1' },
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { ok: r.status === 0, output: (r.error?.message ?? `${r.stderr}${r.stdout}`).trim() };
}

export const agentTools: AgentTools = {
  found(repoRoot) {
    const folders = programFolders(repoRoot);
    const has = (name: string) => folders.some((d) => (process.platform === 'win32' ? ['.exe', '.cmd'] : ['']).some((ext) => isFile(join(d, `${name}${ext}`))));
    const out: AgentName[] = [];
    if (existsSync(claudeConfigFile()) || findClaude(folders) !== null) out.push('claude');
    // The Codex editor extension has no command of its own, but keeps the same folder.
    if (existsSync(process.env.CODEX_HOME ?? join(homedir(), '.codex')) || has('codex')) out.push('codex');
    // Other programs use ~/.gemini too, so only the command counts.
    if (has('gemini')) out.push('gemini');
    return out;
  },
  claude(repoRoot) {
    const folders = programFolders(repoRoot);
    const program = findClaude(folders);
    if (program === null) return null;
    const folder = (path: string) => (process.platform === 'win32' ? path.replace(/\//g, '\\') : path);
    return {
      register: (path, cliBin, home) => runClaude(program, folders, folder(path), claudeAddArgs(cliBin, path, home)),
      unregister: (path) => runClaude(program, folders, folder(path), CLAUDE_REMOVE_ARGS),
    };
  },
};
