import { samePath } from './registry.js';
import { msg } from '@projectbrain/shared';

/**
 * Reads Claude Code's own configuration (~/.claude.json) to tell whether its sessions in this
 * repository load the ProjectBrain MCP server. Claude Code keeps local-scope servers per
 * project path and compares that path exactly, so on Windows "D:/repo" and "d:/repo" are two
 * different projects: a server registered from a terminal may be missing in an editor that
 * opens the folder with another drive-letter case. Pure: the caller reads the file.
 */

export const CLAUDE_SERVER = 'projectbrain';

export interface ClaudeProjectEntry {
  /** The path exactly as Claude Code stores it (one entry per spelling it was opened with). */
  path: string;
  registered: boolean;
  /** The --root the registered server was given, when it has one. */
  serverRoot: string | null;
  /** The ProjectBrain entry point the registered server runs (`node <bin> mcp ...`), when known. */
  serverBin: string | null;
}

export interface ClaudeFinding {
  level: 'ok' | 'warn';
  message: string;
  /** The path to run the fix from, when the fix is "register again from this spelling". */
  registerFrom?: string;
  /** The fix must remove the registered server first (it exists, but starts the wrong thing). */
  replace?: boolean;
}

export interface ClaudeRegistrationReport {
  entries: ClaudeProjectEntry[];
  /** Registered at user scope: every Claude Code session on this machine starts the server. */
  userScope: boolean;
  findings: ClaudeFinding[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function serverOf(servers: unknown): { registered: boolean; root: string | null; bin: string | null } {
  if (!isRecord(servers) || !isRecord(servers[CLAUDE_SERVER])) return { registered: false, root: null, bin: null };
  const args = servers[CLAUDE_SERVER].args;
  if (!Array.isArray(args)) return { registered: true, root: null, bin: null };
  const i = args.indexOf('--root');
  const root = i >= 0 && typeof args[i + 1] === 'string' ? (args[i + 1] as string) : null;
  const first = args[0];
  const bin = typeof first === 'string' && /\.(c|m)?js$/i.test(first) ? first : null;
  return { registered: true, root, bin };
}

/**
 * `cliBin`, when given, is the entry point of the ProjectBrain the person runs; a server that
 * starts another copy is reported, since one update would then reach only one of them.
 */
export function checkClaudeRegistration(config: unknown, repoRoot: string, cliBin?: string): ClaudeRegistrationReport {
  const projects = isRecord(config) && isRecord(config.projects) ? config.projects : {};
  const entries: ClaudeProjectEntry[] = Object.entries(projects)
    .filter(([path]) => samePath(path, repoRoot))
    .map(([path, value]) => {
      const s = serverOf(isRecord(value) ? value.mcpServers : undefined);
      return { path, registered: s.registered, serverRoot: s.root, serverBin: s.bin };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  const user = serverOf(isRecord(config) ? config.mcpServers : undefined);
  const findings: ClaudeFinding[] = [];

  for (const e of entries) {
    if (!e.registered) {
      findings.push({
        level: 'warn',
        message: msg('Claude Code sessions opened as "{path}" get no ProjectBrain tools: the server is not registered for that spelling of the path (Claude Code compares project paths exactly).', { path: e.path }),
        registerFrom: e.path,
      });
    } else if (e.serverRoot !== null && !samePath(e.serverRoot, repoRoot)) {
      findings.push({ level: 'warn', message: msg('The server registered for "{path}" points at another folder (--root {root}).', { path: e.path, root: e.serverRoot }), registerFrom: e.path, replace: true });
    } else if (cliBin !== undefined && e.serverBin !== null && !samePath(e.serverBin, cliBin)) {
      findings.push({
        level: 'warn',
        message: msg('The server registered for "{path}" runs another ProjectBrain copy ({bin}) than this command ({cli}); an update would reach only one of them.', { path: e.path, bin: e.serverBin, cli: cliBin.replace(/\\/g, '/') }),
        registerFrom: e.path,
        replace: true,
      });
    } else {
      findings.push({ level: 'ok', message: msg('Claude Code sessions opened as "{path}" load ProjectBrain.', { path: e.path }) });
    }
  }
  if (user.registered) {
    findings.push({
      level: 'warn',
      message: msg('ProjectBrain is registered at user scope: every Claude Code session on this machine starts it, also in other repositories. Local scope (per repository) is recommended.'),
    });
  }
  if (entries.length === 0 && !user.registered) {
    findings.push({
      level: 'warn',
      message: msg('Claude Code has no ProjectBrain server for this repository (or has not been opened here yet).'),
      registerFrom: repoRoot,
    });
  }
  return { entries, userScope: user.registered, findings };
}
