#!/usr/bin/env node
// Builds the publishable npm package (@canozkanozarpaci/projectbrain, command `projectbrain`) from the workspace.
//
// The workspace packages (@projectbrain/shared, db, core, mcp, web) are internal: they are
// copied into the package's lib/ folder and every "@projectbrain/..." import is rewritten to a
// relative path, so users install one package and nothing internal is published separately.
// Third-party dependencies stay normal dependencies (better-sqlite3 needs its platform binary).
// bundleDependencies is not used: in a global install (npm i -g) npm then skips the
// dependencies of the bundled packages and leaves them as empty folders.
//
// The package folder sits directly in <out>, so npm writes the tarball next to it.
// Usage: pnpm build && node scripts/pack-cli.mjs [--out release]
// Output: <out>/projectbrain/ (the package folder) and <out>/canozkanozarpaci-projectbrain-<version>.tgz.
// It never publishes anything.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const OUT = resolve(ROOT, outArg > 0 ? process.argv[outArg + 1] : 'release');
const PKG_DIR = join(OUT, 'projectbrain');

/** Internal packages in dependency order, with the folders each one ships. */
const INTERNAL = [
  { name: '@projectbrain/shared', dir: 'packages/shared', ship: ['dist'] },
  { name: '@projectbrain/db', dir: 'packages/db', ship: ['dist', 'migrations'] },
  { name: '@projectbrain/core', dir: 'packages/core', ship: ['dist'] },
  { name: '@projectbrain/mcp', dir: 'packages/mcp', ship: ['dist'] },
  { name: '@projectbrain/web', dir: 'packages/web', ship: ['dist'] },
];
const CLI_DIR = 'apps/cli';

/** Runs npm without a shell. On Windows npm is a .cmd file, so its JavaScript entry is run with node instead. */
function runNpm(args, cwd) {
  const cliJs = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (process.platform === 'win32' && existsSync(cliJs)) return execFileSync(process.execPath, [cliJs, ...args], { cwd, encoding: 'utf8' });
  return execFileSync('npm', args, { cwd, encoding: 'utf8' });
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const fail = (message) => {
  console.error(`pack-cli: ${message}`);
  process.exit(1);
};

/** Copies a build folder without source maps, type declarations and build info; the TypeScript sources are not shipped. */
function copyBuild(from, to) {
  cpSync(from, to, {
    recursive: true,
    filter: (src) => statSync(src).isDirectory() || !/(\.map|\.d\.ts|\.tsbuildinfo)$/.test(src),
  });
}

/** Every .js file below `dir`. */
function jsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(@projectbrain\/[\w-]+(?:\/[\w-]+)?)\2/g;

const cli = readJson(join(ROOT, CLI_DIR, 'package.json'));
const version = cli.version;
const internalNames = new Set(INTERNAL.map((p) => p.name));

// Third-party dependencies of everything shipped, with one range each.
const external = {};
const addExternal = (deps, owner) => {
  for (const [name, range] of Object.entries(deps ?? {})) {
    if (internalNames.has(name)) continue;
    if (String(range).startsWith('workspace:')) fail(`${owner} depends on unknown workspace package ${name}`);
    if (external[name] !== undefined && external[name] !== range) fail(`${name} has two ranges: ${external[name]} and ${range} (${owner}); align them first`);
    external[name] = range;
  }
};

for (const p of [...INTERNAL.map((x) => x.dir), CLI_DIR]) {
  if (!existsSync(join(ROOT, p, 'dist'))) fail(`${p}/dist is missing; run "pnpm build" first`);
}

rmSync(PKG_DIR, { recursive: true, force: true });
mkdirSync(PKG_DIR, { recursive: true });

/** "@projectbrain/core/trusted" -> absolute path of the file its exports map points to. */
const entryFiles = new Map();
for (const p of INTERNAL) {
  const manifest = readJson(join(ROOT, p.dir, 'package.json'));
  if (manifest.name !== p.name) fail(`${p.dir}/package.json is named ${manifest.name}, expected ${p.name}`);
  addExternal(manifest.dependencies, p.name);
  const target = join(PKG_DIR, 'lib', p.name.split('/')[1]);
  for (const folder of p.ship) copyBuild(join(ROOT, p.dir, folder), join(target, folder));
  for (const [sub, entry] of Object.entries(manifest.exports ?? {})) {
    const file = typeof entry === 'string' ? entry : entry.default;
    entryFiles.set(sub === '.' ? p.name : `${p.name}/${sub.replace(/^\.\//, '')}`, join(target, file));
  }
}

addExternal(cli.dependencies, cli.name);
copyBuild(join(ROOT, CLI_DIR, 'dist'), join(PKG_DIR, 'dist'));

// Internal imports become relative paths into lib/.
for (const file of [...jsFiles(join(PKG_DIR, 'lib')), ...jsFiles(join(PKG_DIR, 'dist'))]) {
  const text = readFileSync(file, 'utf8');
  const next = text.replace(SPECIFIER, (_, lead, quote, spec) => {
    const target = entryFiles.get(spec);
    if (target === undefined) fail(`${relative(PKG_DIR, file)} imports ${spec}, which no internal package exports`);
    let rel = relative(dirname(file), target).split('\\').join(posix.sep);
    if (!rel.startsWith('.')) rel = `./${rel}`;
    return `${lead}${quote}${rel}${quote}`;
  });
  if (/['"]@projectbrain\//.test(next)) fail(`${relative(PKG_DIR, file)} still names an internal package`);
  if (next !== text) writeFileSync(file, next);
}
for (const file of ['README.md', 'LICENSE', 'NOTICE']) cpSync(join(ROOT, file), join(PKG_DIR, file));
// The font license travels with the font (SIL OFL 1.1, condition 2).
cpSync(join(ROOT, 'packages/web/OFL-BeVietnamPro.txt'), join(PKG_DIR, 'OFL-BeVietnamPro.txt'));

const rootManifest = readJson(join(ROOT, 'package.json'));
// Public source repository: npm uses it for the package page and for relative links in the README.
const REPO_URL = 'https://github.com/aycanozarpaci/projectbrain';

writeJson(join(PKG_DIR, 'package.json'), {
  // npm refuses the plain name "projectbrain" as too similar to the existing "project-brain".
  name: '@canozkanozarpaci/projectbrain',
  version,
  description: 'Local-first project memory and coordination for AI coding agents',
  license: 'Apache-2.0',
  author: 'Can Özkan Özarpacı',
  repository: { type: 'git', url: `git+${REPO_URL}.git` },
  homepage: `${REPO_URL}#readme`,
  bugs: { url: `${REPO_URL}/issues` },
  type: 'module',
  publishConfig: { access: 'public' },
  bin: { projectbrain: './dist/bin.js' },
  files: ['dist', 'lib', 'build.json', 'README.md', 'LICENSE', 'NOTICE', 'OFL-BeVietnamPro.txt'],
  engines: rootManifest.engines,
  keywords: ['mcp', 'ai-agents', 'claude-code', 'codex', 'gemini-cli', 'project-memory', 'local-first'],
  dependencies: Object.fromEntries(Object.entries(external).sort(([a], [b]) => a.localeCompare(b))),
});

// The bin must start with a shebang, or npm's shims cannot run it.
if (!readFileSync(join(PKG_DIR, 'dist', 'bin.js'), 'utf8').startsWith('#!/usr/bin/env node')) fail('dist/bin.js has no shebang');

// Nothing secret-looking or from the developer's machine may end up in the package.
const files = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push(relative(PKG_DIR, full).replace(/\\/g, '/'));
  }
};
walk(PKG_DIR);
const suspicious = files.filter((f) => /(^|\/)(\.env|\.npmrc|.*\.pem|id_rsa|.*\.db|.*\.sqlite|\.projectbrain\/)/.test(f) || /(^|\/)(src|test)\//.test(f));
if (suspicious.length > 0) fail(`unexpected files in the package: ${suspicious.join(', ')}`);

// The build stamp: a running dashboard or MCP server compares it with the one on disk to tell
// the person a newer ProjectBrain was installed (npm resets file times, so times cannot do this).
const hash = createHash('sha256');
for (const f of [...files].sort()) hash.update(`${f}\0`).update(readFileSync(join(PKG_DIR, f))).update('\0');
writeJson(join(PKG_DIR, 'build.json'), { version, id: hash.digest('hex').slice(0, 16), builtAt: new Date().toISOString() });

const packed = runNpm(['pack', '--json', '--pack-destination', '..'], PKG_DIR);
const info = JSON.parse(packed)[0];
console.log(`Packed ${info.filename}: ${info.entryCount} files, ${(info.size / 1024).toFixed(0)} KB (${(info.unpackedSize / 1024).toFixed(0)} KB unpacked)`);
console.log(`Package folder: ${PKG_DIR}`);
