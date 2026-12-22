import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyJournal } from '@projectbrain/db';
import { getBriefContext } from '../src/context-engine.js';
import type { ProjectContext } from '../src/context.js';
import { DISCOVERY_KEY } from '../src/discovery/detectors.js';
import { createFsReader, type SourceReader } from '../src/discovery/reader.js';
import { runDiscovery } from '../src/discovery/run.js';
import { getStatus, initProject } from '../src/project-service.js';
import { proposeMemory, proposeRule } from '../src/proposals.js';
import { getApproval, listMemory } from '../src/queries.js';
import { answerQuestion, addQuestion } from '../src/questions.js';
import { listEvents } from '../src/queries.js';
import type { HumanConfirmation } from '../src/trusted/index.js';
import { approve } from './approve.js';
import { makeTsApp, removeDir, tempDir, writeFiles } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };
const agent = 'agent:codex';
const codeOf = (fn: () => unknown): string => {
  try {
    fn();
    return 'none';
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
};
const approvalId = (r: { approval: { ref: string } }) => Number(r.approval.ref.slice(2));

describe('project memory over time', () => {
  let root: string;
  let ctx: ProjectContext;
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    ctx = initProject(root).ctx;
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });
  const entry = (ref: string) => listMemory(ctx, 'all').find((m) => m.ref === ref)!;
  const init = () => {
    ctx.close();
    const r = initProject(root);
    ctx = r.ctx;
    return r.result;
  };

  describe('keys of discovery', () => {
    it('belong to discovery: every fact has one, and agents cannot propose one', () => {
      for (const f of runDiscovery(ctx.reader).facts) expect(f.key).toMatch(DISCOVERY_KEY);
      expect(codeOf(() => proposeMemory(ctx, { kind: 'fact', summary: 'x', key: 'php.frameworks@.' }, agent))).toBe('VALIDATION');
      expect(codeOf(() => proposeMemory(ctx, { kind: 'fact', summary: 'x', key: 'php.frameworks' }, agent))).toBe('none');
    });

    it.each(['proposed', 'active'])('are taken back from an older %s entry without stopping init', (status) => {
      const p = proposeMemory(ctx, { kind: 'fact', summary: 'Laravel 12', key: 'my.key' }, agent);
      if (status === 'active') approve(ctx, approvalId(p), human);
      ctx.conn.sqlite.prepare("UPDATE memory_entries SET fact_key = 'php.frameworks@.' WHERE fact_key = 'my.key'").run();
      writeFiles(root, { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^12.0' } }) });
      expect(init().stack.frameworks).toContain('Laravel');
      expect(entry(p.target)).toMatchObject({ status, key: null, summary: 'Laravel 12' });
      expect(verifyJournal(ctx.db, ctx.projectId).ok).toBe(true);
      if (status === 'proposed') expect(approve(ctx, approvalId(p), human).status).toBe('approved');
    });
  });

  describe('entries whose source changes', () => {
    const propose = (summary = 'The API listens on 4000', key: string | undefined = 'api.port') => proposeMemory(ctx, { kind: 'fact', summary, key, sourcePath: 'config.yml' }, agent);
    beforeEach(() => writeFiles(root, { 'config.yml': 'port: 4000\n' }));

    it('are active again when the source has its old content back', () => {
      const p = propose();
      approve(ctx, approvalId(p), human);
      writeFiles(root, { 'config.yml': 'port: 5000\n' });
      getStatus(ctx);
      expect(entry(p.target).status).toBe('stale');
      writeFiles(root, { 'config.yml': 'port: 4000\n' });
      getStatus(ctx);
      expect(entry(p.target)).toMatchObject({ status: 'active', verification: 'user_approved' });
      expect(verifyJournal(ctx.db, ctx.projectId).ok).toBe(true);
    });

    it('do not come back when discovery no longer finds the fact in the same source', () => {
      const manifest = listMemory(ctx, 'all').find((m) => m.key === 'node.engine@.')!;
      // What an older detector found in the same file and this one does not.
      ctx.conn.sqlite.prepare("UPDATE memory_entries SET fact_key = 'node.gone@.' WHERE id = ?").run(Number(manifest.ref.slice(2)));
      init();
      expect(entry(manifest.ref).status).toBe('stale');
      getStatus(ctx);
      expect(entry(manifest.ref).status).toBe('stale');
    });

    it('are replaced by a new proposal with the same key once a person approves it', () => {
      const old = propose();
      expect(codeOf(() => propose())).toBe('VALIDATION');
      approve(ctx, approvalId(old), human);
      expect(codeOf(() => propose())).toBe('VALIDATION');
      writeFiles(root, { 'config.yml': 'port: 5000\n' });
      getStatus(ctx);

      const next = propose('The API listens on 5000');
      expect(entry(next.target)).toMatchObject({ status: 'proposed', key: 'api.port', replaces: old.target });
      expect(entry(old.target)).toMatchObject({ status: 'stale', key: 'api.port' });
      expect(getApproval(ctx, approvalId(next)).replacesMemory).toMatchObject({ ref: old.target });
      expect(codeOf(() => propose('Another one'))).toBe('VALIDATION');

      approve(ctx, approvalId(next), human);
      expect(entry(next.target)).toMatchObject({ status: 'active', key: 'api.port' });
      expect(entry(old.target)).toMatchObject({ status: 'superseded', supersededBy: next.target });
      expect(verifyJournal(ctx.db, ctx.projectId).ok).toBe(true);
    });
  });

  it('skips what cannot be read and says so, instead of stopping', () => {
    mkdirSync(join(root, 'locked'));
    writeFileSync(join(root, 'locked', 'package.json'), '{}');
    const denied = (path: string): never => {
      throw Object.assign(new Error(`EACCES: permission denied, '${path}'`), { code: 'EACCES' });
    };
    const inner = createFsReader(root);
    const reader: SourceReader = {
      root: inner.root,
      stat: (rel) => inner.stat(rel),
      list: (rel) => (rel === 'locked' ? denied(rel) : inner.list(rel)),
      read: (rel) => (rel === 'README.md' ? denied(rel) : inner.read(rel)),
    };
    const found = runDiscovery(reader);
    expect(found.skipped).toEqual(expect.arrayContaining([{ path: 'locked', reason: 'unreadable' }, { path: 'README.md', reason: 'unreadable' }]));
    expect(found.facts.map((f) => f.key)).toContain('node.frameworks@.');

    const readme = listMemory(ctx, 'all').find((m) => m.key === 'docs.readme@README.md')!;
    const locked = { ...ctx, reader } as ProjectContext;
    getStatus(locked);
    expect(entry(readme.ref).status).toBe('stale');
    getStatus(ctx);
    expect(entry(readme.ref).status).toBe('active');
  });

  it('gives mandatory rules in full at session start', () => {
    const text = `Never change prices by hand. ${'Reason. '.repeat(60)}\nException: refunds approved by accounting.`;
    approve(ctx, approvalId(proposeRule(ctx, { text, severity: 'mandatory' }, agent)), human);
    expect(getBriefContext(ctx)).toContain('Exception: refunds approved by accounting.');
  });

  describe('answers', () => {
    it('of a person cannot be changed by an agent; a person can still change them', () => {
      const q = addQuestion(ctx, { text: 'Which bank?' }, agent);
      const answered = answerQuestion(ctx, 1, { answer: 'Bank A' }, q.version, 'cli:user');
      expect(codeOf(() => answerQuestion(ctx, 1, { answer: 'Bank B' }, answered.version, agent))).toBe('INVALID_STATE');
      expect(answerQuestion(ctx, 1, { answer: 'Bank C' }, answered.version, 'ui:user').answer).toBe('Bank C');
    });

    it('keep the replaced text in the journal', () => {
      const q = addQuestion(ctx, { text: 'Which bank?' }, agent);
      const first = answerQuestion(ctx, 1, { answer: 'Bank A' }, q.version, agent);
      answerQuestion(ctx, 1, { answer: 'Bank B' }, first.version, agent);
      expect(listEvents(ctx, { limit: 1 })[0]).toMatchObject({ type: 'question.answered', payload: { ref: 'Q-1', previous: { answer: 'Bank A', by: agent } } });
    });
  });
});
