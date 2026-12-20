import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ContextResult, ProposalResult } from '@projectbrain/shared';
import { makeTsApp, removeDir, tempDir } from '../../../packages/core/test/helpers.js';
import { run } from './helpers.js';

describe('projectbrain language', () => {
  let root: string;
  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    expect((await run(root, ['init'])).code).toBe(0);
  });
  afterEach(() => removeDir(root));

  it('shows English when unset, and how to change it', async () => {
    const r = await run(root, ['language']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Record language: English (not set)');
    expect(r.stdout).toContain('projectbrain language <code>');
    expect(JSON.parse((await run(root, ['language', '--json'])).stdout)).toEqual({ code: null, name: 'English' });
  });

  it('sets Turkish: approval summaries and discovery facts are written in Turkish, agents are told', async () => {
    const set = await run(root, ['language', 'tr']);
    expect(set.code).toBe(0);
    expect(set.stdout).toContain('Record language: Turkish (tr)');
    expect(set.stdout).toContain('in Turkish.');

    const p = ProposalResult.parse(JSON.parse((await run(root, ['rules', 'propose', 'Testleri yaz.', '--as', 'agent:codex', '--json'])).stdout));
    expect(p.approval.summary).toBe(`Zorunlu kural ${p.target}: Testleri yaz.`);

    expect((await run(root, ['init'])).code).toBe(0);
    const facts = (await run(root, ['memory', 'list'])).stdout;
    expect(facts).toContain('TypeScript yapılandırması var (tsconfig.json)');
    expect(facts).toContain('Git deposu, geçerli dal main');

    const c = ContextResult.parse(JSON.parse((await run(root, ['context', '--json'])).stdout));
    expect(c.recordLanguage).toBe('tr');
    expect(c.markdown).toContain('in Turkish (tr)');
    expect((await run(root, ['context', '--brief'])).stdout).toContain('in Turkish (tr)');
  });

  it('goes back to English with --clear and refuses unknown codes', async () => {
    await run(root, ['language', 'tr']);
    const cleared = await run(root, ['language', '--clear', '--json']);
    expect(JSON.parse(cleared.stdout)).toEqual({ code: null, name: 'English' });
    const bad = await run(root, ['language', 'qq']);
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toContain('not a known language code');
  });
});
