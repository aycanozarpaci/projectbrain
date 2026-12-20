import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Tells a long-running process (the dashboard, an agent's MCP server) that ProjectBrain was
 * updated on disk after it started. A running process keeps the code it loaded, so without this
 * a person sees an old dashboard, or an agent uses an old server, and nothing says why.
 *
 * The stamp of an installed package is the `build.json` that `pack:cli` writes (npm resets file
 * times on install, so times cannot be used there). In a development checkout there is no
 * build.json; the stamp is then the newest build output of the CLI and the workspace packages.
 */

/** Written by scripts/pack-cli.mjs next to the package's package.json. */
export const BUILD_STAMP_FILE = 'build.json';

/** The folder with the package.json that owns `file`, or null. */
function packageRoot(file: string): string | null {
  let dir = dirname(resolve(file));
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Newest modification time of the .js files below `dir`, and how many there are. */
function newestJs(dir: string): { time: number; count: number } {
  let time = 0;
  let count = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return { time, count };
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      const sub = newestJs(full);
      time = Math.max(time, sub.time);
      count += sub.count;
    } else if (e.name.endsWith('.js')) {
      try {
        time = Math.max(time, statSync(full).mtimeMs);
        count += 1;
      } catch {
        // A file removed while we look: the next check sees the new state.
      }
    }
  }
  return { time, count };
}

/**
 * The stamp of the ProjectBrain code that `entryFile` (the CLI's bin.js) belongs to, as it is on
 * disk now. Null when it cannot be told; callers then never report an update.
 */
export function codeStamp(entryFile: string): string | null {
  const root = packageRoot(entryFile);
  if (root === null) return null;
  const stampFile = join(root, BUILD_STAMP_FILE);
  if (existsSync(stampFile)) {
    try {
      const parsed = JSON.parse(readFileSync(stampFile, 'utf8')) as { id?: unknown };
      return typeof parsed.id === 'string' ? `build:${parsed.id}` : null;
    } catch {
      return null;
    }
  }
  // A development checkout: apps/cli plus the workspace packages it links to.
  const dirs = [join(root, 'dist')];
  const packages = resolve(root, '..', '..', 'packages');
  if (existsSync(packages)) {
    for (const e of readdirSync(packages, { withFileTypes: true })) if (e.isDirectory()) dirs.push(join(packages, e.name, 'dist'));
  }
  let time = 0;
  let count = 0;
  for (const d of dirs) {
    const n = newestJs(d);
    time = Math.max(time, n.time);
    count += n.count;
  }
  return count === 0 ? null : `dev:${Math.round(time)}:${count}`;
}

export interface CodeWatch {
  /** The stamp when the process started. */
  readonly started: string | null;
  /** True once the code on disk differs from the code this process runs. */
  outdated(): boolean;
}

/**
 * Remembers the stamp now and compares it with the disk at most once per `everyMs`. Once an
 * update is seen the answer stays true: the process keeps running old code until it restarts.
 */
export function watchCode(entryFile: string, everyMs = 5000, now: () => number = Date.now): CodeWatch {
  const started = codeStamp(entryFile);
  let checkedAt = now();
  let seen = false;
  return {
    started,
    outdated() {
      if (seen || started === null) return seen;
      const t = now();
      if (t - checkedAt < everyMs) return false;
      checkedAt = t;
      const current = codeStamp(entryFile);
      seen = current !== null && current !== started;
      return seen;
    },
  };
}
