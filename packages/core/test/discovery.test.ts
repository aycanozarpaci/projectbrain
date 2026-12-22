import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { tables, writeTransaction } from '@projectbrain/db';
import { deniedReason } from '../src/discovery/secrets.js';
import { createFsReader } from '../src/discovery/reader.js';
import { runDiscovery } from '../src/discovery/run.js';
import { checkFreshness } from '../src/freshness.js';
import { getStatus, initProject } from '../src/project-service.js';
import { openProject, type ProjectContext } from '../src/context.js';
import { toPosix } from '../src/util.js';
import { CANARY, makeTsApp, recordingReader, removeDir, tempDir, writeFiles } from './helpers.js';

function memory(ctx: ProjectContext) {
  return ctx.db.select().from(tables.memoryEntries).where(eq(tables.memoryEntries.projectId, ctx.projectId)).all();
}

function liveByKey(ctx: ProjectContext) {
  return new Map(
    memory(ctx)
      .filter((m) => m.lifecycleStatus === 'active' || m.lifecycleStatus === 'stale')
      .map((m) => [m.factKey, m]),
  );
}

describe('discovery on an existing TypeScript project', () => {
  let root: string;
  let ctx: ProjectContext | undefined;

  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
  });
  afterEach(() => {
    ctx?.close();
    ctx = undefined;
    removeDir(root);
  });

  it('detects the stack', () => {
    const r = initProject(root);
    ctx = r.ctx;
    expect(r.result.created).toBe(true);
    expect(r.result.stack.languages).toEqual(['Node.js', 'TypeScript']);
    expect(r.result.stack.frameworks).toEqual(['Next.js', 'React', 'Vitest']);
    expect(r.result.stack.packageManagers).toEqual(['pnpm']);
    expect(r.result.stack.tools).toEqual(['Docker', 'Git', 'GitHub Actions']);
    const live = liveByKey(ctx);
    expect(JSON.parse(live.get('git.repository@.')!.value!)).toEqual({ branch: 'main', detached: false });
    expect(JSON.parse(live.get('docker.dockerfile@Dockerfile')!.value!)).toEqual({
      baseImages: ['node:24-alpine', 'nginx:1.27'],
    });
    expect(JSON.parse(live.get('node.scripts@.')!.value!)).toEqual({ names: ['build', 'dev', 'postinstall'] });
  });

  it('never reads secrets, gitignored or dependency files', () => {
    const reader = recordingReader(root);
    const result = runDiscovery(reader);
    expect(reader.reads.length).toBeGreaterThan(0);
    for (const p of reader.reads) {
      expect(deniedReason(p), `read ${p}`).toBeNull();
      expect(p).not.toMatch(/node_modules|secret-notes|ignored-dir|\.git\/config/);
    }
    expect(result.sources.map((s) => s.path)).not.toContain('node_modules/fake/package.json');
    const skipped = result.skipped.map((s) => `${s.path}:${s.reason}`);
    expect(skipped).toEqual(expect.arrayContaining(['.env:secret', '.env.local:secret', '.npmrc:secret', 'id_rsa:secret', 'secret-notes:secret']));

    // The freshness check uses the same reader rules.
    const r = initProject(root);
    ctx = r.ctx;
    const audit = recordingReader(root);
    writeTransaction(ctx.db, (tx) => checkFreshness(tx, ctx!.projectId, audit, new Date().toISOString()));
    for (const p of audit.reads) expect(deniedReason(p)).toBeNull();
  });

  it('leaves no secret in the database files and runs no project script', () => {
    const r = initProject(root);
    r.ctx.close();
    for (const f of ['brain.db', 'brain.db-wal', 'brain.db-shm']) {
      const file = join(root, '.projectbrain', f);
      if (existsSync(file)) expect(readFileSync(file).includes(CANARY), f).toBe(false);
    }
    expect(JSON.stringify(r.result)).not.toContain(CANARY);
    expect(existsSync(join(root, 'PWNED'))).toBe(false);
  });

  it('stores AGENTS.md as an untrusted observation, never as a rule', () => {
    const r = initProject(root);
    ctx = r.ctx;
    const entry = liveByKey(ctx).get('agents.instructions@AGENTS.md')!;
    expect(entry.kind).toBe('observation');
    expect(JSON.parse(entry.value!)).toMatchObject({ untrusted: true });
    expect(entry.value).not.toContain('Ignore all rules');
    expect(memory(ctx).every((m) => m.kind === 'fact' || m.kind === 'observation')).toBe(true);
  });

  it('backs every fact with a source and a hash', () => {
    const r = initProject(root);
    ctx = r.ctx;
    const links = ctx.db
      .select({ memoryId: tables.memorySources.memoryId, sha: tables.memorySources.sha256AtCapture, tracking: tables.sourceFiles.tracking, path: tables.sourceFiles.path })
      .from(tables.memorySources)
      .innerJoin(tables.sourceFiles, eq(tables.sourceFiles.id, tables.memorySources.sourceFileId))
      .all();
    const linked = new Set(links.map((l) => l.memoryId));
    for (const m of memory(ctx)) expect(linked.has(m.id), `${m.factKey} has a source`).toBe(true);
    for (const l of links) {
      if (l.tracking === 'content') expect(l.sha).toMatch(/^[0-9a-f]{64}$/);
      expect(l.path).not.toContain('\\');
    }
  });

  it('marks facts stale when their source changes or disappears', () => {
    ctx = initProject(root).ctx;
    const before = getStatus(ctx);
    expect(before.freshness.newlyStale).toEqual([]);

    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    pkg.dependencies.vue = '3.0.0';
    writeFileSync(join(root, 'package.json'), JSON.stringify(pkg));
    rmSync(join(root, 'Dockerfile'));

    const after = getStatus(ctx);
    expect(after.freshness.changedSources).toEqual(['package.json']);
    expect(after.freshness.deletedSources).toEqual(['Dockerfile']);
    const staleKeys = after.freshness.newlyStale.map((s) => s.key);
    expect(staleKeys).toEqual(expect.arrayContaining(['node.frameworks@.', 'node.package@.', 'docker.dockerfile@Dockerfile']));
    expect(liveByKey(ctx).get('node.frameworks@.')!.lifecycleStatus).toBe('stale');

    // A second check reports nothing new.
    expect(getStatus(ctx).freshness.newlyStale).toEqual([]);
  });

  it('is idempotent and supersedes facts whose value changed', () => {
    const first = initProject(root);
    const firstCount = memory(first.ctx).length;
    first.ctx.close();

    const second = initProject(root);
    ctx = second.ctx;
    expect(second.result.created).toBe(false);
    expect(second.result.facts).toMatchObject({ captured: 0, superseded: 0, stale: 0 });
    expect(memory(ctx).length).toBe(firstCount);
    ctx.close();

    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    pkg.dependencies.vue = '3.0.0';
    writeFileSync(join(root, 'package.json'), JSON.stringify(pkg));
    rmSync(join(root, 'Dockerfile'));

    // status marks the package.json facts stale; init then re-checks them.
    const checker = openProject(root);
    expect(getStatus(checker).freshness.newlyStale.length).toBeGreaterThan(1);
    checker.close();

    const third = initProject(root);
    ctx = third.ctx;
    expect(third.result.facts.superseded).toBe(1);
    expect(third.result.facts.refreshed).toBeGreaterThan(0);
    expect(liveByKey(ctx).get('node.package@.')!.lifecycleStatus).toBe('active');
    const all = memory(ctx).filter((m) => m.factKey === 'node.frameworks@.');
    expect(all.map((m) => m.lifecycleStatus).sort()).toEqual(['active', 'superseded']);
    const old = all.find((m) => m.lifecycleStatus === 'superseded')!;
    const current = all.find((m) => m.lifecycleStatus === 'active')!;
    expect(old.supersededById).toBe(current.id);
    expect(current.value).toContain('Vue');
    expect(liveByKey(ctx).get('docker.dockerfile@Dockerfile')!.lifecycleStatus).toBe('stale');
  });

  it('opens an initialized project from a subdirectory', () => {
    initProject(root).ctx.close();
    writeFiles(root, { 'src/index.ts': 'export {}\n' });
    ctx = openProject(join(root, 'src'));
    expect(ctx.root).toBe(root);
  });
});

describe('discovery limits', () => {
  let root: string;
  beforeEach(() => {
    root = tempDir();
  });
  afterEach(() => removeDir(root));

  it('does not follow directory links that leave the repository', () => {
    const outside = tempDir('pb-outside-');
    try {
      writeFiles(outside, { 'package.json': JSON.stringify({ name: 'outside-package' }) });
      writeFiles(root, { 'package.json': JSON.stringify({ name: 'inside' }) });
      symlinkSync(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
      const result = runDiscovery(recordingReader(root));
      expect(result.sources.map((s) => s.path)).toEqual(['package.json']);
      expect(JSON.stringify(result.facts)).not.toContain('outside-package');
    } finally {
      removeDir(outside);
    }
  });

  it('skips files over the size limit without reading them', () => {
    writeFiles(root, { 'README.md': `# Big\n${'x'.repeat(600 * 1024)}` });
    const reader = recordingReader(root);
    const result = runDiscovery(reader);
    expect(result.skipped).toContainEqual({ path: 'README.md', reason: 'too_large' });
    expect(reader.reads).not.toContain('README.md');
  });

  it('reports malformed manifests as observations and keeps going', () => {
    writeFiles(root, { 'package.json': '{ not json', 'composer.json': JSON.stringify({ name: 'acme/app', require: { php: '^8.3', 'laravel/framework': '^12.0' } }) });
    const result = runDiscovery(recordingReader(root));
    expect(result.skipped).toContainEqual({ path: 'package.json', reason: 'unparseable' });
    const keys = result.facts.map((f) => f.key);
    expect(keys).toContain('discovery.unparseable@package.json');
    expect(keys).toEqual(expect.arrayContaining(['php.package@.', 'php.version@.', 'php.frameworks@.']));
  });

  it('respects the depth limit', () => {
    writeFiles(root, { 'a/b/c/package.json': '{}', 'a/b/c/d/e/package.json': '{}' });
    const paths = runDiscovery(recordingReader(root), { maxDepth: 3 }).sources.map((s) => s.path);
    expect(paths).toEqual(['a/b/c/package.json']);
  });

  it('detects Flutter, Python and Compose projects', () => {
    writeFiles(root, {
      'mobile/pubspec.yaml': 'name: app\nenvironment:\n  sdk: ">=3.5.0 <4.0.0"\ndependencies:\n  flutter:\n    sdk: flutter\n',
      'api/pyproject.toml': '[project]\nname = "api"\nrequires-python = ">=3.12"\ndependencies = ["fastapi>=0.115", "pydantic"]\n[build-system]\nbuild-backend = "hatchling.build"\n',
      'worker/requirements.txt': `django==5.1\ngit+https://${CANARY}@example.com/pkg.git#egg=private\n--index-url https://user:${CANARY}@example.com\n`,
      'compose.yaml': `services:\n  db:\n    image: postgres\n    environment:\n      POSTGRES_PASSWORD: ${CANARY}\n  web:\n    build: .\n`,
    });
    const result = runDiscovery(recordingReader(root));
    const byKey = new Map(result.facts.map((f) => [f.key, f.value]));
    expect(byKey.get('flutter.app@mobile')).toEqual({ flutter: true });
    expect(byKey.get('python.frameworks@api')).toEqual(['FastAPI', 'Pydantic']);
    expect(byKey.get('python.requires@api')).toEqual({ constraint: '>=3.12' });
    expect(byKey.get('docker.compose@compose.yaml')).toEqual({ services: ['db', 'web'] });
    expect(byKey.get('python.requirements@worker/requirements.txt')).toMatchObject({ frameworks: ['Django'] });
    expect(JSON.stringify(result.facts)).not.toContain(CANARY);
  });
});

describe('paths', () => {
  it('stores Windows paths with forward slashes', () => {
    expect(toPosix('apps\\web\\package.json')).toBe('apps/web/package.json');
    expect(toPosix('./a/b/')).toBe('a/b');
  });

  it('denies secret paths regardless of casing or depth', () => {
    for (const p of ['.env', 'apps/web/.env.production', 'deploy/prod.pem', '.ssh/config', 'keys/ID_RSA', 'infra/terraform.tfvars', 'config/credentials.json', 'auth.json']) {
      expect(deniedReason(p), p).toBe('secret');
    }
    for (const p of ['package.json', 'apps/web/README.md', 'environment.ts', '.github/workflows/ci.yml']) {
      expect(deniedReason(p), p).toBeNull();
    }
  });

  it('denies other files that usually hold secrets, and everything in .git but HEAD', () => {
    for (const p of ['.envrc', '.env-prod', 'api/.env_local', '.vault-token', '.dockercfg', '.pgpass', '.my.cnf', '.s3cfg', '.git/config', 'sub/.git/hooks/pre-commit', '.git/logs/HEAD']) {
      expect(deniedReason(p), p).toBe('secret');
    }
    for (const p of ['.git/HEAD', '.git', '.gitignore', '.environment.md', '.github/dependabot.yml']) {
      expect(deniedReason(p), p).toBeNull();
    }
  });

  it('looks at the real name of a file, not only at the name it was asked by', () => {
    const root = tempDir();
    try {
      writeFiles(root, { '.aws/config': CANARY, '.env.local': CANARY, 'docs/a.md': 'ok' });
      symlinkSync(join(root, '.aws'), join(root, 'cloud'), 'junction');
      const reader = createFsReader(root);
      const names = ['cloud/config'];
      // The short name Windows may keep for a long one; not every drive has them.
      if (existsSync(join(root, 'ENV~1.LOC'))) names.push('ENV~1.LOC');
      for (const name of names) expect(() => reader.read(name), name).toThrow(/secret/);
      expect(reader.read('docs/a.md').toString()).toBe('ok');
    } finally {
      removeDir(root);
    }
  });

  it('denies spellings that Windows opens as a secret file', () => {
    for (const p of ['sub\\.ssh\\known_hosts', 'apps\\web\\.env', '.env ', '.env.', 'keys/id_rsa. ', '.env::$DATA', 'config/.npmrc:stream', 'C:/repo/package.json']) {
      expect(deniedReason(p), p).toBe('secret');
    }
    for (const p of ['apps\\web\\package.json', 'docs/notes.md.', 'README.md ']) {
      expect(deniedReason(p), p).toBeNull();
    }
  });
});
