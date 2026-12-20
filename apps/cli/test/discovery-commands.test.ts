import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ErrorOutput, InitResult, StatusResult } from '@projectbrain/shared';
import { CANARY, makeTsApp, removeDir, tempDir } from '../../../packages/core/test/helpers.js';
import { run, spawnCli } from './helpers.js';

describe('projectbrain init / status', () => {
  let root: string;
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
  });
  afterEach(() => removeDir(root));

  it('init --json matches the published schema', async () => {
    const r = await run(root, ['init', '--json']);
    expect(r.code).toBe(0);
    const parsed = InitResult.parse(JSON.parse(r.stdout));
    expect(parsed.stack.frameworks).toContain('Next.js');
    expect(r.stdout).not.toContain(CANARY);
  });

  it('prints a human summary', async () => {
    const r = await run(root, ['init']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('ProjectBrain initialized');
    expect(r.stdout).toContain('Frameworks:       Next.js, React, Vitest');
    expect(r.stdout).toMatch(/\.env\s+\(secret\)/);
    expect(r.stdout).not.toContain(CANARY);
  });

  it('status --json matches the schema and reports stale facts after a change', async () => {
    await run(root, ['init']);
    writeFileSync(join(root, 'README.md'), '# Renamed\n');
    const r = await run(join(root, '.github'), ['status', '--json']);
    expect(r.code).toBe(0);
    const s = StatusResult.parse(JSON.parse(r.stdout));
    expect(s.freshness.changedSources).toEqual(['README.md']);
    expect(s.freshness.newlyStale.map((x) => x.key)).toEqual(['docs.readme@README.md']);
    expect(s.memory.stale).toBe(1);
    expect(s.journal.ok).toBe(true);
  });

  it('status before init exits with 2', async () => {
    const human = await run(root, ['status']);
    expect(human.code).toBe(2);
    expect(human.stderr).toContain('projectbrain init');
    const json = await run(root, ['status', '--json']);
    expect(json.code).toBe(2);
    expect(ErrorOutput.parse(JSON.parse(json.stdout)).error.code).toBe('NOT_INITIALIZED');
  });

  it('rejects an invalid --max-depth', async () => {
    const r = await run(root, ['init', '--max-depth', 'ten']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('expected an integer');
  });

  it('works end to end as a real process', () => {
    const init = spawnCli(root, ['init', '--json']);
    expect(init.stderr).toBe('');
    expect(init.code).toBe(0);
    InitResult.parse(JSON.parse(init.stdout));
    const status = spawnCli(root, ['status']);
    expect(status.code).toBe(0);
    expect(status.stdout).toContain('Journal: ok');
  });
});
