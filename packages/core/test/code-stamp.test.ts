import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeStamp, watchCode } from '../src/code-stamp.js';
import { installedBins, codexServerBlock, hookCommand, addSessionHook } from '../src/integration.js';
import { removeDir, tempDir, writeFiles } from './helpers.js';

describe('telling a running process that ProjectBrain was updated', () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => removeDir(dir));

  it('uses the build stamp of an installed package', () => {
    writeFiles(dir, { 'pkg/package.json': '{"name":"projectbrain"}', 'pkg/build.json': '{"id":"aaaa"}', 'pkg/dist/bin.js': '' });
    const bin = join(dir, 'pkg/dist/bin.js');
    expect(codeStamp(bin)).toBe('build:aaaa');
    let t = 0;
    const watch = watchCode(bin, 1000, () => t);
    expect(watch.outdated()).toBe(false);
    writeFiles(dir, { 'pkg/build.json': '{"id":"bbbb"}' });
    // Checked at most once per interval, then it stays true until the process restarts.
    t = 500;
    expect(watch.outdated()).toBe(false);
    t = 1500;
    expect(watch.outdated()).toBe(true);
    writeFiles(dir, { 'pkg/build.json': '{"id":"aaaa"}' });
    t = 5000;
    expect(watch.outdated()).toBe(true);
  });

  it('uses the newest build output in a development checkout', () => {
    writeFiles(dir, { 'apps/cli/package.json': '{}', 'apps/cli/dist/bin.js': '', 'packages/core/dist/index.js': '', 'packages/core/src/index.ts': '' });
    const bin = join(dir, 'apps/cli/dist/bin.js');
    const before = codeStamp(bin);
    expect(before).toMatch(/^dev:\d+:2$/);
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(dir, 'packages/core/dist/index.js'), later, later);
    expect(codeStamp(bin)).not.toBe(before);
    expect(codeStamp(join(dir, 'nowhere/bin.js'))).toBeNull();
  });

  it('reads which ProjectBrain the Codex block and the SessionStart hook start', () => {
    const codex = `[other]\nx = 1\n${codexServerBlock('C:\\pb\\dist\\bin.js', 'D:/repo')}\n`;
    const settings = addSessionHook({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'graphify' }] }] } }, hookCommand('/opt/pb/dist/bin.js'));
    expect(installedBins(codex, settings)).toEqual({ codex: 'C:/pb/dist/bin.js', hook: '/opt/pb/dist/bin.js' });
    expect(installedBins(null, {})).toEqual({ codex: null, hook: null });
  });
});
