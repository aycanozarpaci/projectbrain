import { afterEach, describe, expect, it } from 'vitest';
import { runDiscovery } from '../src/discovery/run.js';
import { createFsReader } from '../src/discovery/reader.js';
import { getContext } from '../src/context-engine.js';
import { openProject } from '../src/context.js';
import { listMemory } from '../src/queries.js';
import { initProject } from '../src/project-service.js';
import { CANARY, removeDir, tempDir, writeFiles } from './helpers.js';

/** Version fields can hold addresses with a password or token in them. */
const URL_WITH_TOKEN = `git+https://user:${CANARY}@example.com/org/next.git#main`;

const dirs: string[] = [];
function repo(files: Record<string, string>): string {
  const root = tempDir();
  dirs.push(root);
  writeFiles(root, files);
  return root;
}
const facts = (files: Record<string, string>) => runDiscovery(createFsReader(repo(files))).facts;
const valueOf = (files: Record<string, string>, key: string) => facts(files).find((f) => f.key === key)?.value;

describe('version fields', () => {
  afterEach(() => dirs.splice(0).forEach(removeDir));

  it('stores what kind of address it is, never the address', () => {
    const found = facts({
      'package.json': JSON.stringify({
        name: 'app',
        packageManager: `yarn@https://user:${CANARY}@example.com/yarn.tgz`,
        engines: { node: `https://user:${CANARY}@example.com/node` },
        dependencies: { next: URL_WITH_TOKEN, react: `https://example.com/react.tgz?token=${CANARY}`, vue: `${CANARY}/vue#main`, vite: `file:../${CANARY}` },
        devDependencies: { typescript: `git@example.com:${CANARY}/typescript.git` },
      }),
      '.nvmrc': `https://user:${CANARY}@example.com/node\n`,
      'php/composer.json': JSON.stringify({ name: 'a/b', require: { php: `https://${CANARY}@example.com`, 'laravel/framework': URL_WITH_TOKEN } }),
      'dart/pubspec.yaml': `name: app\nenvironment:\n  sdk: "https://${CANARY}@example.com"\n`,
      'py/pyproject.toml': `[project]\nname = "app"\nrequires-python = "https://${CANARY}@example.com"\n`,
    });
    expect(JSON.stringify(found)).not.toContain(CANARY);
    const value = (key: string) => found.find((f) => f.key === key)?.value;
    expect(value('node.frameworks@.')).toEqual([
      { name: 'Next.js', package: 'next', version: 'git' },
      { name: 'React', package: 'react', version: 'url' },
      { name: 'Vite', package: 'vite', version: 'local' },
      { name: 'Vue', package: 'vue', version: 'git' },
    ]);
    expect(value('node.typescript@.')).toEqual({ version: 'git' });
    expect(value('node.packageManager@.')).toEqual({ name: 'yarn', version: 'url' });
  });

  it('keeps every ordinary way to write a version', () => {
    const versions = ['16.0.0', '^19.0.0', '~5.9', '>=24', '>= 18 <25', '1.2.3 - 2.3.4', '20 || >=22', '*', 'x', '3.x', 'v20.11.1', 'latest', 'next', '5.0.0-rc.1', '0.0.0-experimental-7dc903cd-20251203', '1.0.0+build.5', 'workspace:*', 'workspace:^', 'catalog:', 'catalog:react19', 'npm:@scope/other@^2.1.0', '^1.0@dev', '1.0.x-dev', '3.0rc1'];
    for (const version of versions) {
      expect(valueOf({ 'package.json': JSON.stringify({ name: 'app', devDependencies: { typescript: version } }) }, 'node.typescript@.')).toEqual({ version });
    }
    expect(valueOf({ '.nvmrc': 'lts/*\n' }, 'node.versionFile@.nvmrc')).toEqual({ version: 'lts/*' });
    expect(valueOf({ 'composer.json': JSON.stringify({ require: { php: '^8.2|^8.3' } }) }, 'php.version@.')).toEqual({ constraint: '^8.2|^8.3' });
    expect(valueOf({ 'pyproject.toml': '[project]\nname = "a"\nrequires-python = ">=3.11,<4"\n' }, 'python.requires@.')).toEqual({ constraint: '>=3.11,<4' });
    expect(valueOf({ 'package.json': JSON.stringify({ packageManager: 'pnpm@11.0.0+sha512.abc' }) }, 'node.packageManager@.')).toEqual({ name: 'pnpm', version: '11.0.0' });
  });

  it('cleans addresses an older ProjectBrain stored, once, and keeps the journal intact', () => {
    const root = repo({ 'package.json': JSON.stringify({ name: 'app', dependencies: { next: '16.0.0' }, devDependencies: { typescript: '5.9.0' } }) });
    const { ctx } = initProject(root);
    const db = ctx.conn.sqlite;
    db.prepare("UPDATE memory_entries SET value = ? WHERE fact_key = 'node.frameworks@.'").run(JSON.stringify([{ name: 'Next.js', package: 'next', version: URL_WITH_TOKEN }]));
    db.prepare("UPDATE memory_entries SET value = ?, summary = ?, lifecycle_status = 'stale' WHERE fact_key = 'node.typescript@.'").run(JSON.stringify({ version: URL_WITH_TOKEN }), `TypeScript ${URL_WITH_TOKEN} in .`);
    db.pragma('user_version = 0');
    ctx.close();

    const again = openProject(root);
    try {
      expect(JSON.stringify(again.conn.sqlite.prepare('SELECT * FROM memory_entries').all())).not.toContain(CANARY);
      expect(JSON.stringify(again.conn.sqlite.prepare('SELECT * FROM events').all())).not.toContain(CANARY);
      expect(getContext(again, {}).markdown).not.toContain(CANARY);
      expect(listMemory(again, 'all').find((m) => m.key === 'node.typescript@.')).toMatchObject({ summary: 'TypeScript git in .', value: { version: 'git' } });
      expect(again.conn.sqlite.pragma('user_version', { simple: true })).toBe(1);
    } finally {
      again.close();
    }
  });
});
