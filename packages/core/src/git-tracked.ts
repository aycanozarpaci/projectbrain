import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

/**
 * Whether git tracks a database file of a project. `init` keeps `.projectbrain/` out of git, so a
 * tracked brain.db or WAL file came from whoever committed it, and a later pull could change it
 * without a question. The index is read directly, because no package starts processes.
 */

/** The git folder of a working tree: `.git` itself, or the folder a `.git` file names (worktrees, submodules). */
function gitDirOf(tree: string): string | null {
  const dot = join(tree, '.git');
  if (!existsSync(dot)) return null;
  if (statSync(dot).isDirectory()) return dot;
  const target = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, 'utf8'))?.[1];
  return target === undefined ? null : resolve(tree, target);
}

/**
 * Looks for `folder` or a `brain.db*` in it among the paths of a git index. The usual index
 * versions write each path in full, after two bytes that hold its length; that tells a whole path
 * from the end of a longer one. The rare compressed forms (version 4, split index) are not read:
 * there the uid in the project's record still keeps another project's database out.
 */
function indexNames(index: Buffer, folder: string): boolean {
  // Where the file system ignores letter case, git writes `.ProjectBrain` into the same folder.
  const plain = (text: string) => (process.platform === 'win32' || process.platform === 'darwin' ? text.replace(/[A-Z]/g, (c) => c.toLowerCase()) : text);
  const paths = Buffer.from(plain(index.toString('latin1')), 'latin1');
  const wanted = plain(folder);
  for (let at = paths.indexOf(wanted); at !== -1; at = paths.indexOf(wanted, at + 1)) {
    const end = index.indexOf(0, at);
    if (at < 2 || end === -1 || (index.readUInt16BE(at - 2) & 0xfff) !== Math.min(end - at, 0xfff)) continue;
    const path = paths.toString('utf8', at, end);
    if (path === wanted || path.startsWith(`${wanted}/brain.db`)) return true;
  }
  return false;
}

/** True when a repository around `pbDir` tracks the folder itself (as a link) or a database file in it. */
export function databaseIsTracked(pbDir: string): boolean {
  let root = dirname(resolve(pbDir));
  try {
    root = realpathSync.native(root);
  } catch {
    // Not resolvable (some network drives): the plain path is used.
  }
  for (let tree = root; ; tree = dirname(tree)) {
    const gitDir = gitDirOf(tree);
    const index = gitDir === null ? null : join(gitDir, 'index');
    if (index !== null && existsSync(index)) {
      const folder = relative(tree, join(root, basename(pbDir))).replace(/\\/g, '/');
      if (indexNames(readFileSync(index), folder)) return true;
    }
    if (dirname(tree) === tree) return false;
  }
}
