import type { SkippedFile, SourceTracking } from '@projectbrain/shared';
import { decodeText, sha256 } from '../util.js';
import { DETECTORS } from './detectors.js';
import { isUnreadable, type SourceReader } from './reader.js';
import { UnparseableError, type Detector, type Fact } from './types.js';
import { walk } from './walker.js';
import { rec, renderRecord, type RecordText } from '../record-language.js';

const summaryOf = (text: RecordText) => ({ summary: renderRecord(null, text), text });

export interface DiscoveryOptions {
  /** Directory depth below the root that is searched (root files are depth 0). */
  maxDepth?: number;
  maxEntries?: number;
  maxFileBytes?: number;
}

export const DEFAULT_DISCOVERY_OPTIONS: Required<DiscoveryOptions> = {
  maxDepth: 4,
  maxEntries: 50_000,
  maxFileBytes: 512 * 1024,
};

export interface DiscoveredSource {
  path: string;
  detector: string;
  tracking: SourceTracking;
  /** null for presence-only sources. */
  sha256: string | null;
  sizeBytes: number;
}

export interface DiscoveryResult {
  sources: DiscoveredSource[];
  facts: Array<Fact & { provenance: string }>;
  skipped: SkippedFile[];
}

const GIT_DETECTOR_PROVENANCE = 'discovery:git@1';

/**
 * Deterministic, read-only scan. Never executes repository code, reads only files that a
 * detector asks for, and never opens files on the secret deny list.
 */
export function runDiscovery(reader: SourceReader, options: DiscoveryOptions = {}): DiscoveryResult {
  const opts = { ...DEFAULT_DISCOVERY_OPTIONS, ...options };
  const detectorFor = (rel: string): Detector | undefined => DETECTORS.find((d) => d.matches(rel));
  const walked = walk(reader, { ...opts, wanted: (rel) => detectorFor(rel) !== undefined });

  const sources: DiscoveredSource[] = [];
  const facts: DiscoveryResult['facts'] = [];
  const skipped: SkippedFile[] = [...walked.skipped];

  for (const file of walked.files) {
    const detector = detectorFor(file.path);
    if (detector === undefined) continue;
    const provenance = `discovery:${detector.id}@${detector.version}`;
    const tracking = detector.tracking(file.path);

    if (tracking === 'presence') {
      sources.push({ path: file.path, detector: detector.id, tracking, sha256: null, sizeBytes: file.size });
      facts.push(...detector.detect(file.path, '').map((f) => ({ ...f, provenance })));
      continue;
    }
    if (file.size > opts.maxFileBytes) {
      skipped.push({ path: file.path, reason: 'too_large' });
      continue;
    }
    let buf: Buffer;
    try {
      buf = reader.read(file.path);
    } catch (err) {
      if (!isUnreadable(err)) throw err;
      skipped.push({ path: file.path, reason: 'unreadable' });
      continue;
    }
    sources.push({ path: file.path, detector: detector.id, tracking, sha256: sha256(buf), sizeBytes: buf.length });
    try {
      facts.push(...detector.detect(file.path, decodeText(buf)).map((f) => ({ ...f, provenance })));
    } catch (err) {
      if (!(err instanceof UnparseableError)) throw err;
      skipped.push({ path: file.path, reason: 'unparseable' });
      facts.push({
        key: `discovery.unparseable@${file.path}`,
        kind: 'observation',
        ...summaryOf(rec('{file} could not be parsed: {reason}', { file: file.path, reason: err.message })),
        value: { file: file.path },
        source: file.path,
        provenance,
      });
    }
  }

  if (walked.gitPresent) {
    try {
      const git = detectGit(reader);
      sources.push(git.source);
      facts.push({ ...git.fact, provenance: GIT_DETECTOR_PROVENANCE });
    } catch (err) {
      if (!isUnreadable(err)) throw err;
      skipped.push({ path: '.git', reason: 'unreadable' });
    }
  }

  facts.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  sources.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { sources, facts, skipped };
}

/**
 * Reads only `.git/HEAD`. `.git/config` is never read because remote URLs can hold tokens.
 */
function detectGit(reader: SourceReader): { source: DiscoveredSource; fact: Fact } {
  const head = reader.stat('.git/HEAD');
  if (head?.kind === 'file' && head.size < 4096) {
    const buf = reader.read('.git/HEAD');
    const text = decodeText(buf).trim();
    const m = /^ref:\s*refs\/heads\/(.+)$/.exec(text);
    const branch = m?.[1] ?? null;
    return {
      source: { path: '.git/HEAD', detector: 'git', tracking: 'content', sha256: sha256(buf), sizeBytes: buf.length },
      fact: {
        key: 'git.repository@.',
        kind: 'fact',
        ...summaryOf(branch ? rec('Git repository, current branch {branch}', { branch }) : rec('Git repository, detached HEAD')),
        value: { branch, detached: branch === null },
        source: '.git/HEAD',
      },
    };
  }
  // `.git` is a file in worktrees and submodules; track only its presence.
  const st = reader.stat('.git');
  return {
    source: { path: '.git', detector: 'git', tracking: 'presence', sha256: null, sizeBytes: st?.size ?? 0 },
    fact: {
      key: 'git.repository@.',
      kind: 'fact',
      ...summaryOf(rec('Git repository (worktree or submodule)')),
      value: { branch: null, detached: false },
      source: '.git',
    },
  };
}
