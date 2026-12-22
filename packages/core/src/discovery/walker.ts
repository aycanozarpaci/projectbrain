import ignore, { type Ignore } from 'ignore';
import type { SkippedFile } from '@projectbrain/shared';
import { decodeText } from '../util.js';
import { isUnreadable, type SourceReader } from './reader.js';
import { deniedReason } from './secrets.js';

/** Directories that never contain project configuration worth reading. */
export const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  '.git',
  '.projectbrain',
  'node_modules',
  'vendor',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'target',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  '.dart_tool',
  '.turbo',
  '.cache',
  '.idea',
  '.gradle',
  'Pods',
]);

const SOURCE_CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|php|py|dart|go|rs|java|kt|rb|cs|swift|vue|svelte)$/i;

export interface WalkOptions {
  maxDepth: number;
  maxEntries: number;
  maxFileBytes: number;
  /** Allowlist: only files for which this returns true are reported. */
  wanted(rel: string): boolean;
}

export interface WalkedFile {
  path: string;
  size: number;
}

export interface WalkResult {
  files: WalkedFile[];
  skipped: SkippedFile[];
  gitPresent: boolean;
}

interface IgnoreScope {
  base: string;
  ig: Ignore;
}

function relTo(base: string, rel: string): string {
  return base === '' ? rel : rel.slice(base.length + 1);
}

export function walk(reader: SourceReader, opts: WalkOptions): WalkResult {
  const files: WalkedFile[] = [];
  const skipped: SkippedFile[] = [];
  let gitPresent = false;
  let visited = 0;
  let limitHit = false;

  const isIgnored = (scopes: IgnoreScope[], rel: string, isDir: boolean): boolean =>
    scopes.some((s) => {
      const r = relTo(s.base, rel);
      return r !== '' && s.ig.ignores(isDir ? `${r}/` : r);
    });

  /** Runs `fn`; what the system does not let us read is reported and left out, so one folder never stops the scan. */
  const reading = <T>(path: string, fn: () => T): T | undefined => {
    try {
      return fn();
    } catch (err) {
      if (!isUnreadable(err)) throw err;
      skipped.push({ path: path === '' ? '.' : path, reason: 'unreadable' });
      return undefined;
    }
  };

  const visit = (dir: string, depth: number, parentScopes: IgnoreScope[]): void => {
    let scopes = parentScopes;
    const gitignore = dir === '' ? '.gitignore' : `${dir}/.gitignore`;
    const giStat = reading(gitignore, () => reader.stat(gitignore));
    if (giStat === undefined) return;
    if (giStat?.kind === 'file' && giStat.size <= opts.maxFileBytes) {
      const rules = reading(gitignore, () => decodeText(reader.read(gitignore)));
      // Not knowing what this folder wants ignored, nothing in it is opened.
      if (rules === undefined) return;
      scopes = [...parentScopes, { base: dir, ig: ignore().add(rules) }];
    }

    const entries = (reading(dir, () => reader.list(dir)) ?? []).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (limitHit) return;
      visited += 1;
      if (visited > opts.maxEntries) {
        limitHit = true;
        skipped.push({ path: dir === '' ? '.' : dir, reason: 'visit_limit' });
        return;
      }
      const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;

      if (dir === '' && entry.name === '.git') {
        gitPresent = true;
        continue;
      }
      if (entry.kind === 'dir' && SKIPPED_DIRS.has(entry.name)) continue;
      if (deniedReason(rel) !== null) {
        // Report secret-looking files so the user sees they were not read; source code that only
        // happens to be named like one (secrets.ts) is skipped silently to keep the report useful.
        if (!SOURCE_CODE.test(entry.name)) skipped.push({ path: rel, reason: 'secret' });
        continue;
      }
      if (isIgnored(scopes, rel, entry.kind === 'dir')) continue;

      if (entry.kind === 'symlink') {
        // Never followed: a link may point outside the repository.
        if (opts.wanted(rel)) skipped.push({ path: rel, reason: 'symlink' });
        continue;
      }
      if (entry.kind === 'dir') {
        if (depth < opts.maxDepth) visit(rel, depth + 1, scopes);
        continue;
      }
      if (entry.kind === 'file' && opts.wanted(rel)) {
        const st = reading(rel, () => reader.stat(rel));
        if (st) files.push({ path: rel, size: st.size });
      }
    }
  };

  visit('', 0, []);
  return { files, skipped, gitPresent };
}
