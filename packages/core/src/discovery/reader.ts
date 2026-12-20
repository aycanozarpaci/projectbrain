import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { PbError, msg } from '@projectbrain/shared';
import { toPosix } from '../util.js';
import { deniedReason } from './secrets.js';

export type EntryKind = 'file' | 'dir' | 'symlink' | 'other';

export interface DirEntry {
  name: string;
  kind: EntryKind;
}

export interface FileStat {
  kind: EntryKind;
  size: number;
}

/**
 * The only way discovery and freshness checks touch the repository. Every path is
 * repository-relative. Implementations must refuse paths outside the root and denied secrets.
 */
export interface SourceReader {
  readonly root: string;
  stat(rel: string): FileStat | null;
  list(relDir: string): DirEntry[];
  read(rel: string): Buffer;
}

function kindOf(st: { isSymbolicLink(): boolean; isFile(): boolean; isDirectory(): boolean }): EntryKind {
  if (st.isSymbolicLink()) return 'symlink';
  if (st.isFile()) return 'file';
  if (st.isDirectory()) return 'dir';
  return 'other';
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && rel.split(sep)[0] !== '..');
}

export function createFsReader(rootDir: string): SourceReader {
  const root = resolve(rootDir);
  const realRoot = realpathSync(root);

  const abs = (rel: string): string => {
    const p = toPosix(rel);
    if (isAbsolute(rel) || p.split('/').includes('..')) {
      throw new PbError('OUTSIDE_ROOT', msg('path "{path}" is outside the repository', { path: rel }));
    }
    const full = resolve(root, p);
    if (!isInside(root, full)) throw new PbError('OUTSIDE_ROOT', msg('path "{path}" is outside the repository', { path: rel }));
    return full;
  };

  return {
    root,
    stat(rel) {
      try {
        const st = lstatSync(abs(rel));
        return { kind: kindOf(st), size: st.size };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') {
          return null;
        }
        throw err;
      }
    },
    list(relDir) {
      return readdirSync(abs(relDir), { withFileTypes: true }).map((d) => ({ name: d.name, kind: kindOf(d) }));
    },
    read(rel) {
      const p = toPosix(rel);
      if (deniedReason(p) !== null) {
        throw new PbError('SECRET_ACCESS', msg('refusing to read "{path}": it matches the secret deny list', { path: p }));
      }
      const full = abs(p);
      const st = lstatSync(full);
      if (!st.isFile()) throw new PbError('VALIDATION', msg('"{path}" is not a regular file', { path: p }));
      // A parent directory may be a symlink that leaves the repository.
      if (!isInside(realRoot, realpathSync(full))) {
        throw new PbError('OUTSIDE_ROOT', msg('"{path}" resolves outside the repository', { path: p }));
      }
      return readFileSync(full);
    },
  };
}
