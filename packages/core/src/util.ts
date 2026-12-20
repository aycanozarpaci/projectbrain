import { createHash } from 'node:crypto';
import { posix } from 'node:path';

export function nowIso(): string {
  return new Date().toISOString();
}

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Converts any relative path to forward slashes without a leading "./". */
export function toPosix(rel: string): string {
  const p = rel.replace(/\\/g, '/').replace(/^\.\/+/, '');
  return p === '.' ? '' : posix.normalize(p).replace(/\/$/, '');
}

/** Directory of a repository-relative path; "." for the root. */
export function dirOf(rel: string): string {
  const d = posix.dirname(rel);
  return d === '' ? '.' : d;
}

export function baseOf(rel: string): string {
  return posix.basename(rel);
}

/** Decodes UTF-8 and drops a leading byte-order mark. */
export function decodeText(buf: Buffer): string {
  const s = buf.toString('utf8');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function stringOrUndefined(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}
