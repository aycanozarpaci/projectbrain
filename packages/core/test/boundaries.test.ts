import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../', import.meta.url));

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|mts|js|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

function imports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const specs: string[] = [];
  for (const m of text.matchAll(/(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g)) specs.push(m[1]!);
  return specs;
}

const packages = {
  shared: join(repo, 'packages/shared/src'),
  db: join(repo, 'packages/db/src'),
  core: join(repo, 'packages/core/src'),
  mcp: join(repo, 'packages/mcp/src'),
  web: join(repo, 'packages/web/src'),
  cli: join(repo, 'apps/cli/src'),
};

/** Allowed internal dependencies: shared <- db <- core <- (cli | mcp | web). */
const allowed: Record<keyof typeof packages, string[]> = {
  shared: [],
  db: ['@projectbrain/shared'],
  core: ['@projectbrain/shared', '@projectbrain/db'],
  mcp: ['@projectbrain/shared', '@projectbrain/core'],
  // The dashboard is read-only: no database access of its own and no trusted (approval) code.
  web: ['@projectbrain/shared', '@projectbrain/core'],
  // The CLI hosts the MCP server (`projectbrain mcp`); the MCP code itself still cannot reach core/trusted.
  cli: ['@projectbrain/shared', '@projectbrain/db', '@projectbrain/core', '@projectbrain/core/trusted', '@projectbrain/mcp', '@projectbrain/web'],
};

const PROCESS_SPAWNING = /^(node:)?child_process$|^execa$|^cross-spawn$|^shelljs$|^(node:)?cluster$/;
/**
 * The two exceptions, both in the CLI and both without a shell:
 * - `projectbrain ui` opens the person's browser at its own loopback sign-in URL. The file accepts
 *   only http://127.0.0.1 URLs and passes them as a single argument.
 * - `setup` and `agents install/uninstall/doctor` ask the person's installed Claude Code to add or
 *   remove the ProjectBrain server, after the person agreed.
 */
const BROWSER = join('apps', 'cli', 'src', 'open-browser.ts');
const CLAUDE = join('apps', 'cli', 'src', 'agent-tools.ts');
const MAY_SPAWN = new Set([CLAUDE, BROWSER]);

describe('architecture boundaries', () => {
  for (const [name, dir] of Object.entries(packages) as Array<[keyof typeof packages, string]>) {
    it(`${name} imports only what it may`, () => {
      for (const file of sourceFiles(dir)) {
        for (const spec of imports(file)) {
          if (!spec.startsWith('@projectbrain/')) continue;
          expect(allowed[name], `${relative(repo, file)} imports ${spec}`).toContain(spec);
        }
      }
    });
  }

  it('no package can start processes, so discovery cannot run repository scripts', () => {
    for (const dir of Object.values(packages)) {
      for (const file of sourceFiles(dir)) {
        for (const spec of imports(file)) {
          if (MAY_SPAWN.has(relative(repo, file))) continue;
          expect(PROCESS_SPAWNING.test(spec), `${relative(repo, file)} imports ${spec}`).toBe(false);
        }
      }
    }
  });

  it('only the browser opener and the Claude Code registration start a process, never through a shell', () => {
    const files = Object.values(packages).flatMap((dir) => sourceFiles(dir));
    const spawning = files.filter((file) => imports(file).some((spec) => PROCESS_SPAWNING.test(spec))).map((file) => relative(repo, file));
    expect(spawning.sort()).toEqual([...MAY_SPAWN].sort());
    for (const file of MAY_SPAWN) expect(readFileSync(join(repo, file), 'utf8'), file).not.toMatch(/shell:|\bexec(Sync)?\(/);
    expect(readFileSync(join(repo, BROWSER), 'utf8')).toContain('^http:\\/\\/127\\.0\\.0\\.1:');
    // One call, and only the two fixed commands reach it.
    const claude = readFileSync(join(repo, CLAUDE), 'utf8');
    expect(claude.match(/spawnSync\(/g)).toHaveLength(1);
    expect(claude.match(/=> runClaude\(.*$/gm)).toEqual([expect.stringContaining('claudeAddArgs('), expect.stringContaining('CLAUDE_REMOVE_ARGS')]);
  });

  it('the MCP server can never import human-approval code', () => {
    for (const file of sourceFiles(packages.mcp)) {
      expect(imports(file), relative(repo, file)).not.toContain('@projectbrain/core/trusted');
    }
  });
});
