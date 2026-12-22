/**
 * Version fields of a manifest can hold an address instead of a version, and an address can hold a
 * password or token. Only text that reads as a version is stored; an address becomes "git", "url"
 * or "local", and anything else is left out.
 */
const NUMBER = String.raw`[vV]?(?:\d+|[xX*])(?:\.(?:\d+|[xX*]))*(?:[a-z]{1,5}\d{0,5})?(?:[-+][0-9A-Za-z.+-]{1,60})?`;
const TAG = '(?:latest|next|stable|current|node|nightly|canary|beta|alpha|rc|experimental|any|dev-[A-Za-z0-9._-]{1,40})';
const PART = String.raw`(?:(?:[~^]|[<>=!~]=?=?|@)?(?:${NUMBER}|${TAG})(?:@[a-zA-Z]{1,10})?)`;
const RANGE = `${PART}(?:(?:\\s+-\\s+|\\s*\\|\\|?\\s*|\\s*,\\s*|\\s+)${PART})*`;
const VERSION = new RegExp(`^(?:${RANGE}|lts(?:/[a-z*]{1,20})?|workspace:(?:[*^~]|${RANGE})|catalog:[\\w.-]{0,40}|npm:(?:@[\\w.-]{1,60}/)?[\\w.-]{1,60}(?:@${RANGE})?)$`);

const KINDS = new Set(['git', 'url', 'local']);
const MAX_LENGTH = 120;

export function versionText(raw: string): string {
  // "> =18" and "> 18" mean the same as ">=18" and ">18" to every reader of these files.
  const text = raw.trim();
  if (KINDS.has(text)) return text;
  if (text.length <= MAX_LENGTH && VERSION.test(text.replace(/([<>=~^!])\s+/g, '$1'))) return text;
  if (/^(git\b|github:|gitlab:|bitbucket:|gist:|ssh:)|\.git(#.*)?$/i.test(text) || /^[\w.-]+\/[\w.-]+(#.*)?$/.test(text)) return 'git';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return 'url';
  if (/^(file:|link:|portal:|patch:|\.{0,2}[\\/]|~[\\/])/i.test(text)) return 'local';
  return '';
}

/** "pnpm@11.0.0+sha512.…" as name and version; undefined when it does not name a package manager. */
export function packageManagerText(raw: string): { name: string; version: string | null } | undefined {
  const at = raw.indexOf('@');
  const name = at < 0 ? raw : raw.slice(0, at);
  if (!/^[a-z][a-z0-9-]{0,40}$/i.test(name)) return undefined;
  return { name, version: at < 0 ? null : versionText(raw.slice(at + 1)).split('+')[0] || null };
}
