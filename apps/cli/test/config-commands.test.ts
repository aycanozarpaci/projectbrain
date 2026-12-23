import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeDir, tempDir } from '../../../packages/core/test/helpers.js';
import { run } from './helpers.js';

describe('config: personal settings', () => {
  let home: string;
  const previousHome = process.env.PROJECTBRAIN_HOME;
  beforeEach(() => {
    home = tempDir();
    process.env.PROJECTBRAIN_HOME = home;
  });
  afterEach(() => {
    process.env.PROJECTBRAIN_HOME = previousHome;
    removeDir(home);
  });

  it('shows, sets and unsets the language and the theme', async () => {
    const empty = await run(home, ['config']);
    expect(empty.code).toBe(0);
    expect(empty.stdout).toContain('language  (not set');
    expect(empty.stdout).toContain('one of: en, tr');
    expect(empty.stdout).toContain('updates   (not set: the dashboard asks you first)    one of: on, off');

    const set = await run(home, ['config', 'set', 'language', 'tr']);
    expect(set.code).toBe(0);
    expect(set.stdout).toContain('language = tr');
    expect((await run(home, ['config', 'get', 'language'])).stdout).toBe('tr\n');
    expect((await run(home, ['config', 'set', 'language', 'ja'])).stdout).toContain('language = ja');
    await run(home, ['config', 'set', 'language', 'tr']);
    expect(JSON.parse((await run(home, ['config', 'set', 'theme', 'light', '--json'])).stdout)).toEqual({ language: 'tr', theme: 'light' });
    expect(JSON.parse((await run(home, ['config', 'unset', 'language', '--json'])).stdout)).toEqual({ theme: 'light' });
  });

  it('refuses unknown settings and values', async () => {
    const bad = await run(home, ['config', 'set', 'language', 'klingon']);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('language must be one of: en, tr');
    expect((await run(home, ['config', 'set', 'colour', 'red'])).stderr).toContain('unknown setting "colour"');
    expect(JSON.parse((await run(home, ['config', '--json'])).stdout)).toEqual({});
  });
});
