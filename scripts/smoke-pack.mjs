#!/usr/bin/env node
// Installs the packed `projectbrain` tarball into an empty folder and checks that it works the
// way a user would run it: version, init (without reading .env), context, doctor, and an MCP
// handshake over stdio; then a global install (npm i -g) into a temporary prefix.
// Third-party dependencies come from the npm registry (or its cache).
//
// Usage: node scripts/pack-cli.mjs && node scripts/smoke-pack.mjs [--out release]

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const OUT = resolve(ROOT, outArg > 0 ? process.argv[outArg + 1] : 'release');
const manifest = join(OUT, 'projectbrain', 'package.json');
const pkg = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : null;
const version = pkg?.version ?? null;
// node_modules/<name> for a plain name, node_modules/@scope/name for a scoped one.
const pkgPath = pkg ? pkg.name.split('/') : [];
// The tarball of the packed version (npm names it "scope-name-version.tgz"), not an older one.
const tarballName = pkg ? `${pkg.name.replace(/^@/, '').replace('/', '-')}-${version}.tgz` : '';
const tarball = pkg && readdirSync(OUT).includes(tarballName) ? tarballName : null;
if (!tarball) {
  console.error('smoke-pack: no tarball; run "node scripts/pack-cli.mjs" first');
  process.exit(1);
}

function runNpm(args, cwd) {
  const cliJs = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (process.platform === 'win32' && existsSync(cliJs)) return execFileSync(process.execPath, [cliJs, ...args], { cwd, encoding: 'utf8' });
  return execFileSync('npm', args, { cwd, encoding: 'utf8' });
}

const work = mkdtempSync(join(tmpdir(), 'pb-smoke-'));
const install = join(work, 'install');
const repo = join(work, 'repo');
const home = join(work, 'home');
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};

try {
  mkdirSync(install);
  writeFileSync(join(install, 'package.json'), '{ "name": "pb-smoke", "private": true }\n');
  runNpm(['install', '--no-audit', '--no-fund', '--prefer-offline', join(OUT, tarball)], install);
  const bin = join(install, 'node_modules', ...pkgPath, 'dist', 'bin.js');
  const shim = join(install, 'node_modules', '.bin', process.platform === 'win32' ? 'projectbrain.cmd' : 'projectbrain');
  check('installs with a bin shim', existsSync(bin) && existsSync(shim));

  // Its own Claude Code settings folder too, so nothing here can reach the person's.
  const env = { ...process.env, PROJECTBRAIN_HOME: home, CLAUDE_CONFIG_DIR: join(work, 'claude') };
  const pb = (args, cwd = repo) => execFileSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });

  check('--version matches the package', pb(['--version'], work).trim() === version, version);

  mkdirSync(repo);
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'smoke-app', dependencies: { react: '19.0.0' } }));
  writeFileSync(join(repo, 'README.md'), `# Smoke app\n\n${'Notes. '.repeat(500)}\n`);
  writeFileSync(join(repo, '.env'), 'SECRET=PB_SMOKE_CANARY\n');
  const init = pb(['init']);
  check('init detects the stack and skips .env', /React/.test(init) && /\.env\s+\(secret\)/.test(init));

  const setup = pb(['setup', '--yes', '--codex']);
  check('setup connects an agent without questions', /Connected\./.test(setup) && readFileSync(join(repo, '.codex', 'config.toml'), 'utf8').includes('[mcp_servers.projectbrain]'));

  const context = JSON.parse(pb(['context', '--json']));
  check('context reports token savings', context.savings.equivalentTokens >= context.savings.deliveredTokens && context.savings.sourceFiles > 0, JSON.stringify(context.savings));
  check('nothing from .env reaches the database', !readFileSync(join(repo, '.projectbrain', 'brain.db')).includes('PB_SMOKE_CANARY'));
  check('doctor finds no errors', /No errors\./.test(pb(['doctor'])));

  // MCP over stdio: initialize, then list tools.
  const tools = await new Promise((done, fail) => {
    const child = spawn(process.execPath, [bin, 'mcp', '--root', repo, '--agent', 'smoke'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error('MCP server did not answer within 15 s'));
    }, 15_000);
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      for (const line of buffer.split('\n').slice(0, -1)) {
        const msg = JSON.parse(line);
        if (msg.id === 1) {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
        }
        if (msg.id === 2) {
          clearTimeout(timer);
          child.kill();
          done(msg.result.tools.map((t) => t.name));
        }
      }
      buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
    });
    child.on('error', fail);
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1.0.0' } } })}\n`,
    );
  });
  check('MCP server answers over stdio with seven tools', tools.length === 7 && tools.includes('pb_get_context'), tools.join(', '));

  // A global install (npm i -g) lays dependencies out differently; it must run too.
  const prefix = join(work, 'global');
  runNpm(['install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', '--prefer-offline', join(OUT, tarball)], work);
  const globalBin = join(prefix, ...(process.platform === 'win32' ? [] : ['lib']), 'node_modules', ...pkgPath, 'dist', 'bin.js');
  let globalOk = false;
  try {
    globalOk = execFileSync(process.execPath, [globalBin, 'doctor'], { cwd: repo, env, encoding: 'utf8' }).includes('No errors.');
  } catch (err) {
    check('global install runs', false, err instanceof Error ? err.message.split('\n')[0] : String(err));
  }
  if (globalOk) check('global install runs', true);
} catch (err) {
  check('smoke test ran to the end', false, err instanceof Error ? err.message : String(err));
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const failed = checks.filter((c) => !c.ok).length;
console.log(failed === 0 ? `All ${checks.length} checks passed.` : `${failed} of ${checks.length} checks failed.`);
process.exit(failed === 0 ? 0 : 1);
