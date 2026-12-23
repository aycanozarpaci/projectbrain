import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { updateSetting } from '../src/settings.js';
import { isNewer, updatesFile, VERSION_URL, watchUpdates } from '../src/updates.js';
import { removeDir, tempDir } from './helpers.js';

const DAY = 24 * 3600_000;

describe('looking for a newer version', () => {
  let home: string;
  let time: number;
  let asked: Array<{ url: string; init: RequestInit | undefined }>;
  let answer: () => Response | Promise<Response>;
  const npm = ((url: string, init?: RequestInit) => {
    asked.push({ url, init });
    return Promise.resolve().then(answer);
  }) as typeof fetch;
  const watch = (current = '1.1.0') => watchUpdates(current, { home, fetch: npm, now: () => time });

  beforeEach(() => {
    home = tempDir();
    time = Date.parse('2027-01-01T10:00:00Z');
    asked = [];
    answer = () => Response.json({ latest: '1.2.0' });
  });
  afterEach(() => removeDir(home));

  it('never uses the network before the person said yes, or after a no', async () => {
    const w = watch();
    await w.look();
    expect(w.state()).toEqual({ allowed: null, newer: null, lookedAt: null, answered: false });
    updateSetting('updates', 'off', home);
    await w.look();
    expect(asked).toEqual([]);
    expect(existsSync(updatesFile(home))).toBe(false);
  });

  it('asks npm once a day, whatever the number of dashboards, and sends nothing but the question', async () => {
    updateSetting('updates', 'on', home);
    const w = watch();
    await Promise.all([w.look(), w.look()]);
    await w.look();
    await watch().look();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toBe(VERSION_URL);
    expect(VERSION_URL).toMatch(/^https:\/\/registry\.npmjs\.org\/-\/package\/@[a-z]+%2f[a-z]+\/dist-tags$/);
    expect(asked[0]!.init).toMatchObject({ headers: { accept: 'application/json' }, redirect: 'error' });
    expect(asked[0]!.init).not.toHaveProperty('body');
    expect(w.state()).toEqual({ allowed: 'on', newer: '1.2.0', lookedAt: '2027-01-01T10:00:00.000Z', answered: true });
    time += DAY - 1;
    await w.look();
    expect(asked).toHaveLength(1);
    time += 1;
    await w.look();
    expect(asked).toHaveLength(2);
  });

  it('stops saying it when the person turns it off or has updated', async () => {
    updateSetting('updates', 'on', home);
    await watch().look();
    expect(watch('1.2.0').state().newer).toBeNull();
    updateSetting('updates', 'off', home);
    expect(watch().state().newer).toBeNull();
  });

  it('stays silent when npm cannot be reached, keeps what it knew and waits a day', async () => {
    updateSetting('updates', 'on', home);
    const w = watch();
    await w.look();
    time += DAY;
    answer = () => Promise.reject(new TypeError('fetch failed'));
    await w.look();
    await w.look();
    expect(asked).toHaveLength(2);
    expect(w.state()).toMatchObject({ newer: '1.2.0', answered: false });
  });

  it.each([
    ['text', () => new Response('<h1>Sign in to this network</h1>')],
    ['an error', () => Response.json({ latest: '9.9.9' }, { status: 500 })],
    ['markup as a version', () => Response.json({ latest: '9.9.9<script>' })],
    ['a test version', () => Response.json({ latest: '2.0.0-beta.1' })],
    ['no version', () => Response.json({})],
  ])('does not believe %s', async (_what, reply) => {
    updateSetting('updates', 'on', home);
    answer = reply;
    const w = watch();
    await w.look();
    expect(w.state()).toMatchObject({ newer: null, answered: false });
  });

  it('asks again after a broken file or a date in the future, and once when the file cannot be written', async () => {
    updateSetting('updates', 'on', home);
    writeFileSync(updatesFile(home), '{ not json');
    await watch().look();
    expect(asked).toHaveLength(1);
    writeFileSync(updatesFile(home), readFileSync(updatesFile(home), 'utf8').replace('2027', '2099'));
    await watch().look();
    expect(asked).toHaveLength(2);
    const blocked = join(home, 'blocked');
    mkdirSync(join(blocked, 'updates.json'), { recursive: true });
    updateSetting('updates', 'on', blocked);
    const w = watchUpdates('1.1.0', { home: blocked, fetch: npm, now: () => time });
    await w.look();
    await w.look();
    expect(asked).toHaveLength(3);
    expect(w.state().newer).toBe('1.2.0');
  });

  it('compares numbers, not letters', () => {
    expect(isNewer('1.10.0', '1.9.9')).toBe(true);
    expect(isNewer('2.0.0', '1.99.99')).toBe(true);
    for (const [a, b] of [['1.1.0', '1.1.0'], ['1.0.9', '1.1.0'], ['1.2.0-beta', '1.1.0'], ['1.2.0', ''], ['x', '1.0.0']] as const) expect(isNewer(a, b), `${a} > ${b}`).toBe(false);
  });
});
