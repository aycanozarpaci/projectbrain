import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPbError } from '@projectbrain/shared';
import { readRegistry, registerProject, registryPath, withRegistryLock } from '../src/registry.js';
import { removeDir, tempDir } from './helpers.js';

const uid = (n: number) => n.toString(16).padStart(32, '0');
const DIST = fileURLToPath(new URL('../dist/registry.js', import.meta.url));

describe('registry lock', () => {
  let home: string;
  beforeEach(() => {
    home = tempDir();
  });
  afterEach(() => removeDir(home));

  it('releases the lock after writing, also when the write fails', () => {
    registerProject({ uid: uid(1), name: 'one', root: join(home, 'one') }, home);
    expect(existsSync(`${registryPath(home)}.lock`)).toBe(false);
    expect(() =>
      withRegistryLock(home, () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(existsSync(`${registryPath(home)}.lock`)).toBe(false);
  });

  it('waits for a held lock and then gives up with REGISTRY_BUSY, changing nothing', () => {
    registerProject({ uid: uid(1), name: 'one', root: join(home, 'one') }, home);
    writeFileSync(`${registryPath(home)}.lock`, '999999\n');
    let caught: unknown;
    const started = Date.now();
    try {
      withRegistryLock(home, () => registerProject({ uid: uid(2), name: 'two', root: join(home, 'two') }, home), { waitMs: 200 });
    } catch (err) {
      caught = err;
    }
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(isPbError(caught) && caught.code).toBe('REGISTRY_BUSY');
    expect(readRegistry(home).map((p) => p.name)).toEqual(['one']);
  });

  it('removes a lock left behind by a crashed process', () => {
    mkdirSync(home, { recursive: true });
    const lock = `${registryPath(home)}.lock`;
    writeFileSync(lock, '999999\n');
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    registerProject({ uid: uid(3), name: 'three', root: join(home, 'three') }, home);
    expect(readRegistry(home).map((p) => p.name)).toEqual(['three']);
    expect(existsSync(lock)).toBe(false);
  });

  it('keeps every entry when several processes register at the same time', async () => {
    expect(existsSync(DIST), 'build first: pnpm test runs tsc -b').toBe(true);
    const workers = 6;
    const each = 8;
    const script = `
      const { registerProject } = await import(${JSON.stringify(pathToFileURL(DIST).href)});
      const [home, w, each] = process.argv.slice(1);
      for (let i = 0; i < Number(each); i++) {
        const n = Number(w) * 1000 + i;
        registerProject({ uid: n.toString(16).padStart(32, '0'), name: 'p' + n, root: home + '/r' + n }, home);
      }`;
    const run = (w: number) =>
      new Promise<number>((done, fail) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', script, home, String(w), String(each)], { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        child.stderr.on('data', (c: Buffer) => (err += c.toString()));
        child.on('error', fail);
        child.on('exit', (code) => (code === 0 ? done(code) : fail(new Error(`worker ${w} exited ${code}: ${err}`))));
      });
    await Promise.all(Array.from({ length: workers }, (_, w) => run(w + 1)));
    const names = readRegistry(home).map((p) => p.name);
    expect(names).toHaveLength(workers * each);
    expect(new Set(names).size).toBe(workers * each);
    expect(existsSync(`${registryPath(home)}.lock`)).toBe(false);
  });
});
