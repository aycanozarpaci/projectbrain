import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODEX_CONFIG, removeCodexConfig, removeSessionHooks } from './integration.js';

/**
 * Read-only views of what `projectbrain agents install` left on this machine, for the CLI's
 * `agents doctor` and the dashboard's connect wizard. Nothing here writes or runs anything.
 */

/** Personal Claude Code settings in a repository, where `--hook` adds the SessionStart hook. */
export const CLAUDE_LOCAL_SETTINGS = '.claude/settings.local.json';

/** Where Claude Code keeps its user settings, including local-scope MCP servers per project. */
export function claudeConfigFile(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return dir ? join(dir, '.claude.json') : join(homedir(), '.claude.json');
}

export type ClaudeConfigRead = { ok: true; json: unknown } | { ok: false; reason: 'missing' | 'invalid' };

/** Claude Code's settings file, parsed; a missing or broken file is a result, not an error. */
export function readClaudeConfig(file: string): ClaudeConfigRead {
  if (!existsSync(file)) return { ok: false, reason: 'missing' };
  try {
    return { ok: true, json: JSON.parse(readFileSync(file, 'utf8')) as unknown };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

export interface AgentSetup {
  /** The ProjectBrain SessionStart hook is in .claude/settings.local.json. */
  hook: boolean;
  /** The ProjectBrain server block is in .codex/config.toml. */
  codex: boolean;
}

function readText(root: string, rel: string): string | null {
  const p = join(root, rel);
  try {
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  } catch {
    return null;
  }
}

/** Which of the files `agents install` writes already hold ProjectBrain's part. */
export function readAgentSetup(root: string): AgentSetup {
  const settings = readText(root, CLAUDE_LOCAL_SETTINGS);
  let hook = false;
  if (settings !== null && settings.trim() !== '') {
    try {
      hook = removeSessionHooks(JSON.parse(settings) as unknown).removed > 0;
    } catch {
      hook = false;
    }
  }
  const codex = readText(root, CODEX_CONFIG);
  return { hook, codex: codex !== null && removeCodexConfig(codex).removed };
}
