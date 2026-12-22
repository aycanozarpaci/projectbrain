/**
 * Secret deny list. Discovery already reads only allowlisted file names; this list is the
 * second line of defense and also guards paths given by users or agents (memory sources).
 * It is checked before gitignore rules, so a "!" rule can never re-include these paths.
 */

const DENIED_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.docker', '.kube', '.azure', '.gcloud']);

const DENIED_PATTERNS: readonly RegExp[] = [
  // .env, .env.local, .env-prod, .env_old
  /^\.env(?![a-z0-9])/i,
  /^\.envrc$/i,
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
  /^\.vault-token$/i,
  /^\.dockercfg$/i,
  /^\.pgpass$/i,
  /^\.my\.cnf$/i,
  /^\.s3cfg$/i,
];

/**
 * Returns "secret" when any segment of the repository-relative path is a denied directory or
 * matches a denied name pattern, otherwise null. Of a `.git` folder only `HEAD` may be read:
 * its config, hooks and logs can hold remote addresses with tokens.
 *
 * Segments are compared the way Windows opens them: either slash separates them, trailing dots
 * and spaces are dropped (".env " opens ".env"), and a segment with ":" is refused outright,
 * because "name:stream" (".env::$DATA") opens a data stream of "name".
 */
export function deniedReason(relPath: string): 'secret' | null {
  const segments = relPath.split(/[\\/]+/).filter((s) => s !== '');
  for (const [i, raw] of segments.entries()) {
    if (raw.includes(':')) return 'secret';
    const seg = raw.replace(/[. ]+$/, '');
    if (seg === '') continue;
    if (seg.toLowerCase() === '.git' && i < segments.length - 1 && segments.slice(i + 1).join('/') !== 'HEAD') return 'secret';
    if (DENIED_DIRS.has(seg.toLowerCase())) return 'secret';
    if (DENIED_PATTERNS.some((re) => re.test(seg))) return 'secret';
  }
  return null;
}
