import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PB_DIR } from './context.js';

/**
 * A project's own icon: a file an agent (or a person) puts into `.projectbrain/`, which the
 * dashboard shows in place of the first letter. The first one that exists counts. The file is
 * only ever drawn as a picture, never put into a page.
 */
export const ICON_FILES = [
  { path: `${PB_DIR}/icon.svg`, type: 'image/svg+xml', maxBytes: 64 * 1024 },
  { path: `${PB_DIR}/icon.png`, type: 'image/png', maxBytes: 512 * 1024 },
] as const;

export interface ProjectIcon {
  /** Relative to the project folder. */
  path: string;
  type: string;
  /** Changes with the file, so a browser asks again for a new icon. */
  version: string;
  bytes: Buffer;
}

const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Whether a browser will draw it: an SVG without the namespace stays blank in an <img>. */
function drawable(type: string, bytes: Buffer): boolean {
  if (type === 'image/png') return bytes.subarray(0, PNG_START.length).equals(PNG_START);
  const text = bytes.toString('utf8');
  return hasNamespace(text) && isComplete(text);
}

// The file may come with a cloned repository, so both checks take time in proportion to its size.

/** Whether an <svg> tag has the SVG namespace. */
function hasNamespace(text: string): boolean {
  for (const [tag] of text.matchAll(/<svg\b[^<>]*>/g)) {
    if (/\sxmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/.test(tag)) return true;
  }
  return false;
}

/** Whether the picture is closed at the end of the file; only comments may follow. */
function isComplete(text: string): boolean {
  let rest = text.trimEnd();
  while (rest.endsWith('-->')) {
    const start = rest.lastIndexOf('<!--', rest.length - 7);
    if (rest.length < 7 || start === -1) return false;
    rest = rest.slice(0, start).trimEnd();
  }
  return rest.endsWith('</svg>') || rest.endsWith('/>');
}

/** The icon, null without a file, or 'unusable' when there is one that cannot be shown. Links are not followed. */
export function projectIcon(root: string): ProjectIcon | 'unusable' | null {
  for (const { path, type, maxBytes } of ICON_FILES) {
    const file = join(root, path);
    try {
      const s = lstatSync(file, { throwIfNoEntry: false });
      if (s === undefined) continue;
      if (!s.isFile() || s.size === 0 || s.size > maxBytes) return 'unusable';
      const bytes = readFileSync(file);
      if (bytes.length > maxBytes || !drawable(type, bytes)) return 'unusable';
      return { path, type, version: `${Math.round(s.mtimeMs).toString(36)}-${s.size.toString(36)}`, bytes };
    } catch {
      return 'unusable'; // being written right now, or not readable
    }
  }
  return null;
}
