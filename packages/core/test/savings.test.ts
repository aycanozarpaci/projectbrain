import { afterEach, describe, expect, it } from 'vitest';
import {
  estimateTokens,
  getContext,
  initProject,
  listEvents,
  openProject,
  agentActivity,
  BRIEF_ACTOR,
  percentSaved,
  recordBriefDelivery,
  recordContextDelivery,
  SAVINGS_FILE_CAP_BYTES,
  SAVINGS_METHOD,
  tokenSavings,
  type ProjectContext,
} from '../src/index.js';
import { makeTsApp, removeDir, tempDir, writeFiles } from './helpers.js';

const dirs: string[] = [];

/** A small project whose README has a fixed heading and `bytes` of body text. */
function project(files: Record<string, string> = {}, readmeBytes = 0): ProjectContext {
  const root = tempDir();
  dirs.push(root);
  makeTsApp(root);
  writeFiles(root, { 'README.md': `# TS App\n\nA fixture.\n${'x'.repeat(readmeBytes)}\n`, ...files });
  return initProject(root).ctx;
}

/** package.json with frameworks, scripts and an engine, padded to about `bytes` so reading it costs something. */
function manifest(bytes: number): string {
  return JSON.stringify(
    {
      name: 'ts-app',
      private: true,
      description: 'd'.repeat(bytes),
      packageManager: 'pnpm@11.0.0',
      engines: { node: '>=24' },
      scripts: { dev: 'next dev', build: 'next build' },
      dependencies: { next: '16.0.0', react: '19.0.0' },
      devDependencies: { typescript: '^5.9.0' },
    },
    null,
    2,
  );
}

function savingsOf(files: Record<string, string> = {}, readmeBytes = 0, input: Record<string, unknown> = {}) {
  const ctx = project(files, readmeBytes);
  try {
    return getContext(ctx, input).savings;
  } finally {
    ctx.close();
  }
}

describe('token savings of one context', () => {
  afterEach(() => dirs.splice(0).forEach(removeDir));
  it('compares the context with opening the manifest whose frameworks and scripts it carries', () => {
    const ctx = project({ 'package.json': manifest(20_000) });
    try {
      const r = getContext(ctx, {});
      const s = r.savings;
      expect(s.deliveredTokens).toBe(estimateTokens(r.markdown));
      expect(s.deliveredTokens).toBe(r.tokens.estimated);
      expect(s.sourcePaths).toEqual(['package.json']);
      expect(s.sourceFiles).toBe(1);
      // The 20 KB manifest is about 5,000 tokens to read.
      expect(s.equivalentTokens).toBeGreaterThan(5_000);
      expect(s.savedTokens).toBe(s.equivalentTokens - s.deliveredTokens);
      expect(s.savedTokens).toBeGreaterThan(0);
    } finally {
      ctx.close();
    }
  });

  it('does not count files the agent only saw a title or a name of', () => {
    // A 20 KB README gives the context only its title; a Dockerfile, compose file and CI workflow only their names.
    const plain = savingsOf();
    const named = savingsOf(
      {
        Dockerfile: `FROM node:24\n${'RUN echo build\n'.repeat(2_000)}`,
        'docker-compose.yml': `services:\n  web:\n    image: web\n${'# padding\n'.repeat(2_000)}`,
        '.github/workflows/ci.yml': `name: CI\non: push\njobs: {}\n${'# padding\n'.repeat(2_000)}`,
      },
      20_000,
    );
    expect(named.sourcePaths).toEqual(['package.json']);
    expect(named.savedTokens).toBe(plain.savedTokens);
    expect(named.equivalentTokens - named.deliveredTokens).toBe(plain.equivalentTokens - plain.deliveredTokens);
  });

  it('counts a big file at most once and at most 32 KB', () => {
    expect(SAVINGS_FILE_CAP_BYTES).toBe(32 * 1024);
    const forty = savingsOf({ 'package.json': manifest(40_000) });
    const eighty = savingsOf({ 'package.json': manifest(80_000) });
    expect(forty.deliveredTokens).toBe(eighty.deliveredTokens);
    expect(eighty.equivalentTokens).toBe(forty.equivalentTokens);
    const small = savingsOf({ 'package.json': manifest(0) });
    // The capped manifest costs about 8,192 tokens instead of a few hundred.
    expect(forty.equivalentTokens - small.equivalentTokens).toBeGreaterThan(7_500);
    expect(forty.equivalentTokens - small.equivalentTokens).toBeLessThanOrEqual(SAVINGS_FILE_CAP_BYTES / 4);
  });

  it('does not count lockfiles or agent instruction files as savings', () => {
    const plain = savingsOf();
    const withLock = savingsOf({ 'pnpm-lock.yaml': `lockfileVersion: '9.0'\n${'# padding\n'.repeat(20_000)}` });
    const withInstructions = savingsOf({ 'CLAUDE.md': `# Notes\n${'Always be careful.\n'.repeat(3_000)}`, 'docs/AGENTS.md': `# More\n${'y'.repeat(30_000)}\n` });
    expect(withLock.savedTokens).toBe(plain.savedTokens);
    expect(withInstructions.savedTokens).toBe(plain.savedTokens);
  });

  it('counts only what fits in the budget', () => {
    // Many packages make many memory entries, more than a small budget holds.
    const many = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`packages/p${i}/package.json`, JSON.stringify({ name: `p${i}`, scripts: { build: 'tsc' }, dependencies: { react: '19.0.0' } })]),
    );
    const ctx = project(many, 20_000);
    const full = getContext(ctx, {}).savings;
    const t = getContext(ctx, { maxTokens: 256 });
    ctx.close();
    expect(t.truncated).toBe(true);
    const tight = t.savings;
    expect(tight.deliveredTokens).toBeLessThan(full.deliveredTokens);
    expect(tight.sourceFiles).toBeLessThanOrEqual(full.sourceFiles);
    expect(tight.equivalentTokens).toBeGreaterThanOrEqual(tight.deliveredTokens);
  });

  it('never reports a negative saving', () => {
    const root = tempDir();
    dirs.push(root);
    const ctx = initProject(root).ctx;
    try {
      const s = getContext(ctx, {}).savings;
      expect(s.sourceFiles).toBe(0);
      expect(s.equivalentTokens).toBe(s.deliveredTokens);
      expect(s.savedTokens).toBe(0);
    } finally {
      ctx.close();
    }
  });

  it('can be measured without writing anything', () => {
    const ctx = project();
    try {
      writeFiles(ctx.root, { 'package.json': JSON.stringify({ name: 'changed', dependencies: { express: '5.0.0' } }) });
      const before = listEvents(ctx, { limit: 1000 });
      const checkedBefore = ctx.conn.sqlite.prepare('SELECT path, last_checked_at, sha256 FROM source_files ORDER BY id').all();
      getContext(ctx, {}, { checkSources: false });
      expect(listEvents(ctx, { limit: 1000 })).toEqual(before);
      expect(ctx.conn.sqlite.prepare('SELECT path, last_checked_at, sha256 FROM source_files ORDER BY id').all()).toEqual(checkedBefore);
      // The normal path still re-checks the sources and flags the change.
      getContext(ctx, {});
      expect(listEvents(ctx, { limit: 1000 }).length).toBeGreaterThan(before.length);
    } finally {
      ctx.close();
    }
  });
});

describe('recorded token savings', () => {
  afterEach(() => dirs.splice(0).forEach(removeDir));
  it('adds up the contexts delivered to agents, newest first', () => {
    const ctx = project({ 'package.json': manifest(10_000) });
    try {
      expect(tokenSavings(ctx)).toMatchObject({ deliveries: 0, deliveredTokens: 0, equivalentTokens: 0, savedTokens: 0, savedPercent: null, since: null, lastAt: null, olderExcluded: 0, recent: [] });
      const a = getContext(ctx, {});
      recordContextDelivery(ctx, 'agent:claude-code', a);
      const b = getContext(ctx, { maxTokens: 300 });
      recordContextDelivery(ctx, 'agent:codex', b);

      const t = tokenSavings(ctx);
      expect(t.deliveries).toBe(2);
      expect(t.contexts).toBe(2);
      expect(t.briefs).toBe(0);
      expect(t.since).not.toBeNull();
      expect(t.lastAt! >= t.since!).toBe(true);
      expect(t.deliveredTokens).toBe(a.savings.deliveredTokens + b.savings.deliveredTokens);
      expect(t.equivalentTokens).toBe(a.savings.equivalentTokens + b.savings.equivalentTokens);
      expect(t.savedTokens).toBe(t.equivalentTokens - t.deliveredTokens);
      expect(t.savedPercent).toBe(percentSaved(t.deliveredTokens, t.equivalentTokens));
      expect(t.savedPercent).toBeGreaterThan(0);
      expect(t.recent.map((r) => r.actor)).toEqual(['agent:codex', 'agent:claude-code']);
      expect(t.recent[0]).toMatchObject({ kind: 'context', deliveredTokens: b.savings.deliveredTokens, savedTokens: b.savings.savedTokens, task: null });
      expect(tokenSavings(ctx, { recent: 1 }).recent).toHaveLength(1);
    } finally {
      ctx.close();
    }
  });

  it('keeps each project separate and does not touch the journal', () => {
    const one = project();
    const two = project();
    try {
      const before = listEvents(one, { limit: 1000 });
      recordContextDelivery(one, 'agent:x', getContext(one, {}, { checkSources: false }));
      expect(listEvents(one, { limit: 1000 })).toEqual(before);
      expect(tokenSavings(one).deliveries).toBe(1);
      expect(tokenSavings(two).deliveries).toBe(0);
    } finally {
      one.close();
      two.close();
    }
  });

  it('survives reopening the project', () => {
    const ctx = project();
    const root = ctx.root;
    recordContextDelivery(ctx, 'agent:x', getContext(ctx, {}));
    ctx.close();
    const again = openProject(root);
    try {
      expect(tokenSavings(again).deliveries).toBe(1);
    } finally {
      again.close();
    }
  });

  it('counts the session-start text as a cost that saves nothing, and not as an agent', () => {
    const ctx = project({ 'package.json': manifest(10_000) });
    try {
      recordContextDelivery(ctx, 'agent:claude-code', getContext(ctx, {}));
      const before = tokenSavings(ctx);
      const text = 'ProjectBrain: shared project memory for ts-app.\nIn progress: T-1 Build it\n';
      recordBriefDelivery(ctx, text);
      const t = tokenSavings(ctx);
      expect(t).toMatchObject({ deliveries: 2, contexts: 1, briefs: 1, savedTokens: before.savedTokens });
      expect(t.deliveredTokens).toBe(before.deliveredTokens + estimateTokens(text));
      expect(t.recent[0]).toMatchObject({ kind: 'brief', actor: BRIEF_ACTOR, savedTokens: 0, sourceFiles: 0 });
      expect(agentActivity(ctx).map((a) => [a.actor, a.contexts])).toEqual([['agent:claude-code', 1]]);
    } finally {
      ctx.close();
    }
  });

  it('keeps measurements from the older method but leaves them out of every total', () => {
    const ctx = project();
    try {
      // What a server built before this method still writes: no kind, no method.
      ctx.conn.sqlite
        .prepare("INSERT INTO context_deliveries (project_id, actor, task_ref, delivered_tokens, equivalent_tokens, source_files, created_at) VALUES (?, 'agent:old', NULL, 700, 26000, 17, '2026-12-18T23:00:00.000Z')")
        .run(ctx.projectId);
      expect(tokenSavings(ctx)).toMatchObject({ deliveries: 0, savedTokens: 0, olderExcluded: 1, recent: [] });
      recordContextDelivery(ctx, 'agent:new', getContext(ctx, {}));
      const t = tokenSavings(ctx);
      expect(t).toMatchObject({ deliveries: 1, olderExcluded: 1 });
      expect(t.recent.map((r) => r.actor)).toEqual(['agent:new']);
      expect(ctx.conn.sqlite.prepare('SELECT method FROM context_deliveries ORDER BY id').all()).toEqual([{ method: 1 }, { method: SAVINGS_METHOD }]);
      // The agent's reads still count; its old savings do not.
      expect(agentActivity(ctx).find((a) => a.actor === 'agent:old')).toMatchObject({ contexts: 1, savedTokens: 0 });
    } finally {
      ctx.close();
    }
  });

  it('rounds the percentage down and never below zero', () => {
    expect(percentSaved(100, 1000)).toBe(90);
    expect(percentSaved(1, 3)).toBe(66);
    expect(percentSaved(5, 5)).toBe(0);
    expect(percentSaved(0, 0)).toBeNull();
  });
});
