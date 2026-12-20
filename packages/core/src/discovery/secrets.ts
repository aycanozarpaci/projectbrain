/**
 * Secret deny list. Discovery already reads only allowlisted file names; this list is the
 * second line of defense and also guards paths given by users or agents (memory sources).
 * It is checked before gitignore rules, so a "!" rule can never re-include these paths.
 */

const DENIED_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.docker', '.kube', '.azure', '.gcloud']);

const DENIED_PATTERNS: readonly RegExp[] = [
  /^\.env$/i,
  /^\.env\./i,
  /\.env$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /\.keystore$/i,
  /\.ppk$/i,
  /\.asc$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^\.npmrc$/i,
  /^\.yarnrc(\.yml)?$/i,
  /^\.pypirc$/i,
  /^_?\.?netrc$/i,
  /^\.git-credentials$/i,
  /^auth\.json$/i,
  /^credentials/i,
  /secret/i,
  /^service-account.*\.json$/i,
  /\.tfvars(\.json)?$/i,
  /\.tfstate(\.backup)?$/i,
  /^\.htpasswd$/i,
];

/**
 * Returns "secret" when any segment of the repository-relative path is a denied directory or
 * matches a denied name pattern, otherwise null.
 *
 * Segments are compared the way Windows opens them: either slash separates them, trailing dots
 * and spaces are dropped (".env " opens ".env"), and a segment with ":" is refused outright,
 * because "name:stream" (".env::$DATA") opens a data stream of "name".
 */
export function deniedReason(relPath: string): 'secret' | null {
  const segments = relPath.split(/[\\/]+/).filter((s) => s !== '');
  for (const raw of segments) {
    if (raw.includes(':')) return 'secret';
    const seg = raw.replace(/[. ]+$/, '');
    if (seg === '') continue;
    if (DENIED_DIRS.has(seg.toLowerCase())) return 'secret';
    if (DENIED_PATTERNS.some((re) => re.test(seg))) return 'secret';
  }
  return null;
}
