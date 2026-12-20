/**
 * End-to-end tests, one per item of PROJECT_SPEC "Acceptance tests", plus the Sprint 4 CLI
 * surface. People act through the CLI (a scripted prompter stands in for the terminal); agents
 * act through MCP sessions on the same database.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openProject } from '@projectbrain/core';
import { createServer } from '@projectbrain/mcp';
import { DoctorResult, ExportSnapshot, NextResult, StatusResult, TaskDetail, TaskView } from '@projectbrain/shared';
import { CANARY, makeTsApp, removeDir, tempDir } from '../../../packages/core/test/helpers.js';
import { run, scriptedPrompter, spawnCli } from './helpers.js';

const typeShownCode = (q: string) => /Type (\w+)/.exec(q)?.[1] ?? '';
const asHuman = (n = 1) => scriptedPrompter(Array.from({ length: n }, () => typeShownCode));

interface Agent {
  call: (name: string, args?: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown>; text: string }>;
  listTools: () => Promise<string[]>;
  close: () => Promise<void>;
}

async function agentSession(root: string, name: string): Promise<Agent> {
  const server = createServer({ root, agent: name });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name, version: '1.0.0' });
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    call: async (tool, args = {}) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { isError?: boolean; structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
      return { isError: r.isError, structuredContent: r.structuredContent, text: r.content[0]?.text ?? '' };
    },
    listTools: async () => (await client.listTools()).tools.map((t) => t.name),
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe('PROJECT_SPEC acceptance tests', () => {
  let root: string;
  const agents: Agent[] = [];
  const agent = async (name: string) => {
    const a = await agentSession(root, name);
    agents.push(a);
    return a;
  };
  const json = async <T>(args: string[]): Promise<T> => {
    const r = await run(root, [...args, '--json']);
    if (r.code !== 0) throw new Error(`${args.join(' ')} -> ${r.code}: ${r.stdout}${r.stderr}`);
    return JSON.parse(r.stdout) as T;
  };

  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    expect((await run(root, ['init'])).code).toBe(0);
  });
  afterEach(async () => {
    for (const a of agents.splice(0)) await a.close();
    removeDir(root);
  });

  it('1. init detects the stack of a TypeScript project without reading .env or running scripts', async () => {
    const status = StatusResult.parse(await json(['status']));
    expect(status.stack.languages).toContain('TypeScript');
    expect(status.stack.frameworks).toContain('Next.js');
    expect(existsSync(join(root, 'PWNED'))).toBe(false);
    for (const file of ['brain.db', 'brain.db-wal']) {
      const p = join(root, '.projectbrain', file);
      if (existsSync(p)) expect(readFileSync(p).includes(CANARY)).toBe(false);
    }
  });

  it('2. discovery records are source-backed and go stale when the source changes', async () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'ts-app', dependencies: { vue: '3.0.0' } }));
    const status = StatusResult.parse(await json(['status']));
    expect(status.freshness.changedSources).toContain('package.json');
    expect(status.memory.stale).toBeGreaterThan(0);
  });

  it('3. an architecture proposal is inactive until a person approves it; a rejection stays rejected', async () => {
    const codex = await agent('codex');
    await codex.call('pb_decision', { action: 'propose', title: 'Use SQLite', decision: 'Local SQLite file' });
    await codex.call('pb_decision', { action: 'propose', title: 'Use Postgres', decision: 'Server database' });
    expect((await codex.call('pb_get_context')).text).not.toContain('Use SQLite');

    expect((await run(root, ['review', 'approve', 'A-1'], asHuman())).code).toBe(0);
    expect((await run(root, ['review', 'reject', 'A-2', '--reason', 'Local-first'], asHuman())).code).toBe(0);
    const ctx = (await codex.call('pb_get_context')).text;
    expect(ctx).toContain('Use SQLite');
    expect(ctx).not.toContain('Use Postgres');
    expect((await run(root, ['review', 'approve', 'A-2'], asHuman())).stderr).toMatch(/already rejected/);
  });

  it('4. approval commands refuse non-interactive input; no MCP tool can resolve an approval', async () => {
    const codex = await agent('codex');
    await codex.call('pb_request_approval', { type: 'rule', text: 'Never edit migrations by hand' });
    const piped = spawnCli(root, ['review', 'approve', 'A-1'], 'y\n');
    expect(piped.code).toBe(3);
    expect(piped.stderr).toMatch(/interactive terminal/);
    expect(await codex.listTools()).not.toEqual(expect.arrayContaining([expect.stringMatching(/approve|reject|resolve/)]));
    const status = StatusResult.parse(await json(['status']));
    expect(status.approvals.pending).toBe(1);
    expect(status.rules.active).toBe(0);
  });

  it('5. a modified or deleted journal event is reported as a chain break', async () => {
    await run(root, ['tasks', 'add', 'Something']);
    expect((await run(root, ['doctor'])).code).toBe(0);
    const ctx = openProject(root);
    try {
      ctx.conn.sqlite.prepare("UPDATE events SET actor = 'cli:someone-else' WHERE seq = 2").run();
    } finally {
      ctx.close();
    }
    const r = await run(root, ['doctor', '--json']);
    expect(r.code).toBe(5);
    expect(DoctorResult.parse(JSON.parse(r.stdout)).checks.find((c) => c.name === 'event journal')?.level).toBe('error');
    expect(StatusResult.parse(await json(['status'])).journal.ok).toBe(false);

    const ctx2 = openProject(root);
    try {
      ctx2.conn.sqlite.prepare('DELETE FROM events WHERE seq = 3').run();
    } finally {
      ctx2.close();
    }
    expect((await run(root, ['doctor'])).stdout).toMatch(/ERROR event journal/);
  });

  it('6. two agent sessions read the same active task, decision and unresolved question', async () => {
    const claude = await agent('claude-code');
    const codex = await agent('codex');
    await claude.call('pb_task', { action: 'create', title: 'Add login', acceptance_criteria: ['works'], ready: true });
    await claude.call('pb_question', { action: 'open', text: 'Which OAuth provider?' });
    await claude.call('pb_decision', { action: 'propose', title: 'GitHub OAuth', decision: 'Only GitHub' });
    await run(root, ['review', 'approve', 'A-1'], asHuman());
    await codex.call('pb_task', { action: 'start', task_id: 'T-1', expected_version: 1 });

    for (const a of [claude, codex]) {
      const ctx = (await a.call('pb_get_context', { task_id: 'T-1' })).text;
      expect(ctx).toContain('[in_progress] Add login');
      expect(ctx).toContain('GitHub OAuth');
      expect(ctx).toContain('Which OAuth provider?');
    }
  });

  it('7. dependency cycles are rejected; a task cannot be completed without the required evidence', async () => {
    await run(root, ['tasks', 'add', 'Schema', '--criteria', 'migration runs', '--ready']);
    await run(root, ['tasks', 'add', 'API', '--criteria', 'endpoint works', '--ready', '--depends-on', 'T-1']);
    const cycle = await run(root, ['tasks', 'depend', 'T-1', '--on', 'T-2', '--json']);
    expect(cycle.code).toBe(1);
    expect(JSON.parse(cycle.stdout).error.code).toBe('DEPENDENCY_CYCLE');
    expect(TaskDetail.parse(await json(['tasks', 'show', 'T-1'])).task.dependsOn).toEqual([]);

    await run(root, ['tasks', 'move', 'T-1', 'in_progress']);
    const noEvidence = await run(root, ['tasks', 'move', 'T-1', 'done', '--json']);
    expect(JSON.parse(noEvidence.stdout).error).toMatchObject({ code: 'GATE_FAILED', details: { unmet: ['no evidence for criterion 1: migration runs'] } });
    expect((await run(root, ['tasks', 'evidence', 'T-1', '--kind', 'command', '--summary', 'pnpm db:migrate ok'])).code).toBe(0);
    expect(TaskView.parse(await json(['tasks', 'move', 'T-1', 'done'])).status).toBe('done');
  });

  it('8. concurrent stale writes are rejected instead of overwriting', async () => {
    const codex = await agent('codex');
    await run(root, ['tasks', 'add', 'Shared', '--ready']);
    expect((await run(root, ['tasks', 'move', 'T-1', 'blocked', '--expected-version', '1'])).code).toBe(0);
    const stale = await codex.call('pb_task', { action: 'start', task_id: 'T-1', expected_version: 1 });
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain('VERSION_CONFLICT');
    expect((await run(root, ['tasks', 'edit', 'T-1', '--title', 'x', '--expected-version', '1'])).code).toBe(4);
    expect(TaskView.array().parse(await json(['tasks', 'list']))[0]).toMatchObject({ title: 'Shared', status: 'blocked', version: 2 });
  });

  it('9. CLI and MCP share one source of truth', async () => {
    const claude = await agent('claude-code');
    await run(root, ['tasks', 'add', 'From the CLI', '--ready']);
    await claude.call('pb_task', { action: 'create', title: 'From MCP', ready: true });
    const next = NextResult.parse(await json(['next']));
    expect(next.ready.map((t) => [t.title, t.createdBy])).toEqual([
      ['From the CLI', 'cli:user'],
      ['From MCP', 'agent:claude-code'],
    ]);
    const status = (await claude.call('pb_get_status')).structuredContent as { next: { ready: Array<{ title: string }> } };
    expect(status.next.ready.map((t) => t.title)).toEqual(['From the CLI', 'From MCP']);
  });
});

describe('Sprint 4 CLI', () => {
  let root: string;
  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    expect((await run(root, ['init'])).code).toBe(0);
  });
  afterEach(() => removeDir(root));

  it('changes phases only with a person at a terminal, and orders `next` by phase', async () => {
    expect((await run(root, ['phases', 'add', 'MVP'])).code).toBe(3);
    expect(spawnCli(root, ['phases', 'add', 'MVP'], 'y\n').code).toBe(3);
    expect((await run(root, ['phases', 'add', 'Beta'], asHuman())).code).toBe(0);
    expect((await run(root, ['phases', 'add', 'MVP', '--position', '1', '--review'], asHuman())).code).toBe(0);
    expect((await run(root, ['phases'])).stdout).toMatch(/1\. P-2\s+MVP.*review required[\s\S]*2\. P-1\s+Beta/);

    await run(root, ['tasks', 'add', 'Beta work', '--ready', '--phase', 'P-1']);
    await run(root, ['tasks', 'add', 'MVP work', '--criteria', 'ok', '--ready', '--phase', 'P-2']);
    const next = await run(root, ['next']);
    expect(next.stdout.indexOf('MVP work')).toBeLessThan(next.stdout.indexOf('Beta work'));
    expect(TaskDetail.parse(await json(root, ['tasks', 'show', 'T-2'])).task.requiresReview).toBe(true);

    expect((await run(root, ['phases', 'remove', 'P-1'], asHuman())).stderr).toMatch(/still has tasks/);
    expect((await run(root, ['tasks', 'waive-review', 'T-2', '--reason', 'small'])).code).toBe(3);
    expect((await run(root, ['tasks', 'waive-review', 'T-2', '--reason', 'small'], asHuman())).code).toBe(0);
  });

  it('runs the review flow for a task end to end', async () => {
    await run(root, ['tasks', 'add', 'Payments', '--criteria', 'refunds work', '--ready', '--review']);
    await run(root, ['tasks', 'move', 'T-1', 'in_progress']);
    await run(root, ['tasks', 'evidence', 'T-1', '--kind', 'test', '--summary', 'refund tests pass', '--criteria', '1']);
    expect(JSON.parse((await run(root, ['tasks', 'move', 'T-1', 'done', '--json'])).stdout).error.code).toBe('REVIEW_REQUIRED');
    expect((await run(root, ['tasks', 'move', 'T-1', 'in_review'])).code).toBe(0);

    const list = await run(root, ['review']);
    expect(list.stdout).toContain('A-1    [pending] Review T-1: Payments');
    const approved = await run(root, ['review', 'approve', 'A-1'], asHuman());
    expect(approved.code).toBe(0);
    expect(approved.stderr).toContain('refund tests pass');
    expect(approved.stdout).toContain('T-1 is now done');
    expect(TaskDetail.parse(await json(root, ['tasks', 'show', 'T-1'])).task.status).toBe('done');
    expect((await run(root, ['doctor'])).code).toBe(0);
  });

  it('asks the person about tasks left in review with nobody asked', async () => {
    await run(root, ['tasks', 'add', 'Old work', '--criteria', 'works', '--ready']);
    await run(root, ['tasks', 'move', 'T-1', 'in_progress']);
    await run(root, ['tasks', 'evidence', 'T-1', '--kind', 'test', '--summary', 'tests pass']);
    await run(root, ['tasks', 'move', 'T-1', 'in_review']);
    // What older versions left behind: in review, but no request.
    const ctx = openProject(root);
    try {
      ctx.conn.sqlite.prepare('DELETE FROM approval_requests').run();
    } finally {
      ctx.close();
    }
    expect((await run(root, ['doctor'])).stdout).toContain('T-1 is in review without a pending review request');
    const list = await run(root, ['review', 'list']);
    expect(list.stderr).toContain('Asked you to review T-1: they were waiting in review with nobody asked.');
    expect(list.stdout).toContain('[pending] Review T-1: Old work');
    expect((await run(root, ['review', 'list'])).stderr).toBe('');
  });

  it('exports JSON and Markdown and refuses to overwrite without --force', async () => {
    await run(root, ['tasks', 'add', 'Login', '--criteria', 'works']);
    const snapshot = ExportSnapshot.parse(JSON.parse((await run(root, ['export'])).stdout));
    expect(snapshot.tasks.map((t) => t.title)).toEqual(['Login']);
    expect(ExportSnapshot.parse(JSON.parse((await run(root, ['export', '--events'])).stdout)).events?.length).toBe(snapshot.journal.events);

    expect((await run(root, ['export', '--format', 'markdown', '--out', 'brain.md'])).code).toBe(0);
    expect(readFileSync(join(root, 'brain.md'), 'utf8')).toContain('- [ ] **T-1** Login');
    expect((await run(root, ['export', '--format', 'markdown', '--out', 'brain.md'])).stderr).toMatch(/--force/);
    expect((await run(root, ['export', '--out', 'brain.md', '--force'])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'brain.md'), 'utf8')).format).toBe('projectbrain-export');
    expect((await run(root, ['export', '--format', 'xml'])).code).toBe(1);
  });
});

/** `--json` helper for the second suite. */
async function json(root: string, args: string[]): Promise<unknown> {
  const r = await run(root, [...args, '--json']);
  if (r.code !== 0) throw new Error(`${args.join(' ')} -> ${r.code}: ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout);
}
