import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { answerQuestion, approvalDigest, estimateTokens, getApproval, getQuestion, getTask, type ProjectContext, getStatus, initProject, openProject, setRecordLanguage, TOOL_DEFINITION_TOKENS, tokenSavings } from '@projectbrain/core';
import { approve as approveShown, type HumanConfirmation } from '@projectbrain/core/trusted';
import { makeTsApp, removeDir, tempDir } from '../../core/test/helpers.js';
import { createServer, OUTDATED_NOTE } from '../src/server.js';

/** A person who reads the request as it is now and approves it at once. */
const approve = (ctx: ProjectContext, id: number, human: HumanConfirmation) => approveShown(ctx, id, human, approvalDigest(getApproval(ctx, id)));

interface Session {
  client: Client;
  close: () => Promise<void>;
}

async function connect(root: string, clientName: string, agent?: string, outdated?: () => boolean): Promise<Session> {
  const server = createServer({ root, agent, outdated });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: clientName, version: '1.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

interface ToolResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: Array<{ type: string; text?: string }>;
}

async function call(s: Session, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await s.client.callTool({ name, arguments: args })) as ToolResult;
}

/** Calls a tool and expects success. */
async function ok<T = Record<string, unknown>>(s: Session, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await call(s, name, args);
  if (r.isError) throw new Error(`${name} failed: ${r.content[0]?.text}`);
  return r.structuredContent as T;
}

const errorOf = (r: ToolResult) => (r.structuredContent as { error: { code: string; message: string } }).error;

describe('MCP server', () => {
  let root: string;
  const sessions: Session[] = [];
  const open = async (name: string, agent?: string) => {
    const s = await connect(root, name, agent);
    sessions.push(s);
    return s;
  };

  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    initProject(root).ctx.close();
  });
  afterEach(async () => {
    for (const s of sessions.splice(0)) await s.close();
    removeDir(root);
  });

  it('offers exactly the seven planned tools, none of which can approve', async () => {
    const s = await open('claude-code');
    const { tools } = await s.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ['pb_decision', 'pb_get_context', 'pb_get_status', 'pb_memory', 'pb_question', 'pb_request_approval', 'pb_task'].sort(),
    );
    const schemas = JSON.stringify(tools.map((t) => t.inputSchema));
    expect(schemas).not.toMatch(/"(approve|reject|archive|resolve|confirm)"/);
  });

  it('lets two agent sessions on the same project see each other\'s work', async () => {
    const claude = await open('claude-code');
    const codex = await open('codex-mcp-client', 'codex');

    const task = await ok<{ ref: string; version: number }>(claude, 'pb_task', {
      action: 'create',
      title: 'Add login',
      acceptance_criteria: ['login works'],
      ready: true,
    });
    await ok(claude, 'pb_question', { action: 'open', text: 'Which OAuth scopes?', blocking: true, task_id: task.ref });
    await ok(claude, 'pb_decision', { action: 'propose', title: 'Use GitHub OAuth', decision: 'GitHub is the only provider' });

    const status = await ok<{ next: { ready: Array<{ ref: string }> }; questions: { blocking: number }; pendingApprovals: unknown[] }>(codex, 'pb_get_status');
    expect(status.next.ready.map((t) => t.ref)).toEqual([task.ref]);
    expect(status.questions.blocking).toBe(1);
    expect(status.pendingApprovals).toHaveLength(1);

    // codex starts the task; claude's copy is now out of date and must not overwrite it.
    const started = await ok<{ task: { status: string; version: number } }>(codex, 'pb_task', {
      action: 'start',
      task_id: task.ref,
      expected_version: task.version,
      note: 'Taking this one',
    });
    expect(started.task.status).toBe('in_progress');
    const conflict = await call(claude, 'pb_task', { action: 'finish', task_id: task.ref, expected_version: task.version });
    expect(conflict.isError).toBe(true);
    expect(errorOf(conflict).code).toBe('VERSION_CONFLICT');

    const ctx = await call(claude, 'pb_get_context', { task_id: task.ref });
    const md = ctx.content[0]?.text ?? '';
    expect(md).toContain('login works');
    expect(md).toContain('Which OAuth scopes?');
    expect(md).toContain('Taking this one');
    expect(md).toContain('agent:codex');
    expect(md).not.toContain('Use GitHub OAuth'); // proposed, not active

    const answered = await ok<{ status: string }>(codex, 'pb_question', { action: 'answer', question_id: 'Q-1', answer: 'read:user only' });
    expect(answered.status).toBe('answered');
  });

  it('records each agent as itself and keeps the journal intact', async () => {
    const claude = await open('claude-code');
    const codex = await open('some client', 'Codex CLI');
    await ok(claude, 'pb_task', { action: 'create', title: 'A' });
    await ok(codex, 'pb_task', { action: 'create', title: 'B' });
    const ctx = openProject(root);
    try {
      const actors = ctx.conn.sqlite.prepare("SELECT DISTINCT actor FROM events WHERE type = 'session.started' ORDER BY actor").all() as Array<{ actor: string }>;
      expect(actors.map((a) => a.actor)).toEqual(['agent:claude-code', 'agent:codex-cli']);
      const created = ctx.conn.sqlite.prepare("SELECT actor FROM events WHERE type = 'task.created' ORDER BY seq").all() as Array<{ actor: string }>;
      expect(created.map((a) => a.actor)).toEqual(['agent:claude-code', 'agent:codex-cli']);
      expect(getStatus(ctx).journal.ok).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it('can only request approval; a person approves outside MCP', async () => {
    const s = await open('claude-code');
    const rule = await ok<{ target: string; approval: { ref: string; status: string } }>(s, 'pb_request_approval', {
      type: 'rule',
      text: 'Never edit generated migrations by hand',
    });
    expect(rule.approval.status).toBe('pending');

    // Approval-looking calls are refused by the schemas.
    for (const [name, args] of [
      ['pb_decision', { action: 'approve', title: 'x', decision: 'y' }],
      ['pb_request_approval', { type: 'approval', text: 'x' }],
      ['pb_memory', { action: 'approve' }],
    ] as const) {
      const r = await call(s, name, args);
      expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
    }

    let md = (await call(s, 'pb_get_context')).content[0]?.text ?? '';
    expect(md).not.toContain('Never edit generated migrations');
    expect(md).toMatch(/waits for human approval/);

    // The CLI path (trusted API with a terminal confirmation) activates it; the agent then sees it.
    const ctx = openProject(root);
    try {
      approve(ctx, Number(rule.approval.ref.slice(2)), { channel: 'cli-tty', code: 'ABC123', actor: 'cli:user' });
    } finally {
      ctx.close();
    }
    md = (await call(s, 'pb_get_context')).content[0]?.text ?? '';
    expect(md).toContain('MANDATORY: Never edit generated migrations by hand');
  });

  it('proposes an import package from a file; only a person applies it', async () => {
    const s = await open('claude-code');
    mkdirSync(join(root, '.projectbrain/imports'), { recursive: true });
    writeFileSync(
      join(root, '.projectbrain/imports/plan.json'),
      JSON.stringify({ title: 'plan', phases: [{ key: 'F01', name: 'Login', state: 'done', tasks: [{ title: 'Rotate ids', status: 'done' }] }] }),
    );
    const r = await ok<{ target: string; counts: { phases: number }; approval: { ref: string; status: string; targetType: string } }>(s, 'pb_request_approval', {
      type: 'import',
      file: '.projectbrain/imports/plan.json',
    });
    expect(r).toMatchObject({ target: 'I-1', counts: { phases: 1 }, approval: { status: 'pending', targetType: 'import' } });
    expect((await call(s, 'pb_request_approval', { type: 'import', file: '.env' })).isError).toBe(true);
    const status = await ok<{ phases: unknown[] }>(s, 'pb_get_status');
    expect(status.phases).toEqual([]);
  });

  it('tells the agent, in every answer, when ProjectBrain was updated after the server started', async () => {
    let updated = false;
    const s = await connect(root, 'claude-code', undefined, () => updated);
    sessions.push(s);
    const texts = async () => (await call(s, 'pb_get_status')).content.map((c) => c.text);
    expect(await texts()).not.toContain(OUTDATED_NOTE);
    updated = true;
    const now = await texts();
    expect(now).toContain(OUTDATED_NOTE);
    expect(OUTDATED_NOTE).toContain('/mcp');
  });

  it('reports a phase as a pending one-phase package', async () => {
    const s = await open('codex');
    const r = await ok<{ target: string; counts: { phases: number; tasks: number }; approval: { status: string; targetType: string; requestedBy: string } }>(s, 'pb_request_approval', {
      type: 'phase',
      key: 'F74',
      name: 'Reconciliation wizard',
      state: 'in_progress',
      tasks: [{ title: 'Wizard steps', status: 'in_progress' }],
    });
    expect(r).toMatchObject({ target: 'I-1', counts: { phases: 1, tasks: 1 }, approval: { status: 'pending', targetType: 'import', requestedBy: 'agent:codex' } });
    expect((await call(s, 'pb_request_approval', { type: 'phase', key: 'F75', state: 'done' })).isError).toBe(true);
    expect((await call(s, 'pb_request_approval', { type: 'phase', key: 'F74' })).isError).toBe(true);
    const status = await ok<{ phases: unknown[] }>(s, 'pb_get_status');
    expect(status.phases).toEqual([]);
  });

  it('counts every context it delivers toward the token savings', async () => {
    const s = await open('claude-code');
    const task = await ok<{ ref: string }>(s, 'pb_task', { action: 'create', title: 'Add login', acceptance_criteria: ['login works'] });
    const first = await ok<{ savings: { deliveredTokens: number; equivalentTokens: number; savedTokens: number } }>(s, 'pb_get_context', { task_id: task.ref });
    expect(first.savings.equivalentTokens).toBeGreaterThanOrEqual(first.savings.deliveredTokens);
    await call(s, 'pb_get_context');
    const ctx = openProject(root);
    try {
      const t = tokenSavings(ctx);
      expect(t.deliveries).toBe(2);
      expect(t.recent[1]).toMatchObject({ actor: 'agent:claude-code', task: task.ref, deliveredTokens: first.savings.deliveredTokens, equivalentTokens: first.savings.equivalentTokens });
      expect(t.recent[0]?.task).toBeNull();
    } finally {
      ctx.close();
    }
  });

  it('adds what every other answer costs to the total, apart from the contexts', async () => {
    const s = await open('claude-code');
    let given = 0;
    for (const [name, args] of [['pb_get_status', {}], ['pb_task', { action: 'create', title: 'A' }]] as const) {
      given += (await call(s, name, args)).content.reduce((n, c) => n + estimateTokens(c.text ?? ''), 0);
    }
    const ctx = openProject(root);
    try {
      expect(tokenSavings(ctx)).toMatchObject({ deliveries: 0, deliveredTokens: given, answerTokens: given, savedTokens: 0, recent: [] });
    } finally {
      ctx.close();
    }
  });

  it('counts a file once per session, and again only when its content changed', async () => {
    const manifest = (next: string) => writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'ts-app', description: 'd'.repeat(20_000), scripts: { dev: 'next dev' }, dependencies: { next } }));
    const saved = async (s: Session) => (await ok<{ savings: { savedTokens: number } }>(s, 'pb_get_context')).savings.savedTokens;
    manifest('16.0.0');
    initProject(root).ctx.close();
    const s = await open('claude-code');
    expect(await saved(s)).toBeGreaterThan(4_000);
    expect(await saved(s)).toBe(0);
    // Changed and not captured again: the entry is stale, so the agent has to open the file.
    manifest('16.0.1');
    expect(await saved(s)).toBe(0);
    initProject(root).ctx.close();
    expect(await saved(s)).toBeGreaterThan(4_000);
    expect(await saved(s)).toBe(0);
    expect(await saved(await open('codex'))).toBeGreaterThan(4_000);
  });

  it('knows about how much its tool definitions add to a session', async () => {
    const { tools } = await (await open('claude-code')).client.listTools();
    const measured = estimateTokens(JSON.stringify(tools));
    expect(Math.abs(TOOL_DEFINITION_TOKENS - measured) / measured).toBeLessThan(0.1);
  });

  it('changes a task completely or not at all', async () => {
    const s = await open('claude-code');
    type Task = { ref: string; version: number; title: string; status: string };
    const task = await ok<Task>(s, 'pb_task', { action: 'create', title: 'Old', ready: true });
    const refused = await call(s, 'pb_task', { action: 'update', task_id: task.ref, expected_version: task.version, title: 'New', status: 'done' });
    expect(refused.isError).toBe(true);
    const tooLong = await call(s, 'pb_task', { action: 'start', task_id: task.ref, expected_version: task.version, note: 'x'.repeat(50_000) });
    expect(errorOf(tooLong).code).toBe('VALIDATION');
    const ctx = openProject(root);
    try {
      expect(getTask(ctx, 1)).toMatchObject({ title: 'Old', status: 'ready', version: task.version });
      expect(getStatus(ctx).journal.ok).toBe(true);
    } finally {
      ctx.close();
    }
    const done = await ok<{ task: Task; handoff: { text: string } }>(s, 'pb_task', { action: 'start', task_id: task.ref, expected_version: task.version, note: 'Started' });
    expect(done).toMatchObject({ task: { status: 'in_progress' }, handoff: { text: 'Started' } });
  });

  it('leaves the answer of a person alone, and asks for the version before it changes its own', async () => {
    const s = await open('claude-code');
    for (const text of ['Which bank?', 'Which currency?']) await ok(s, 'pb_question', { action: 'open', text });
    const ctx = openProject(root);
    answerQuestion(ctx, 1, { answer: 'Bank A' }, getQuestion(ctx, 1).version, 'ui:user');
    ctx.close();
    const answer = (id: string, text: string, version?: number) => call(s, 'pb_question', { action: 'answer', question_id: id, answer: text, ...(version === undefined ? {} : { expected_version: version }) });
    expect(errorOf(await answer('Q-1', 'Bank B', 2)).code).toBe('INVALID_STATE');
    expect(errorOf(await answer('Q-1', 'Bank B')).code).toBe('INVALID_STATE');
    const own = await answer('Q-2', 'EUR');
    expect(own.isError).toBeFalsy();
    expect(errorOf(await answer('Q-2', 'USD')).code).toBe('VALIDATION');
    const version = (own.structuredContent as { version: number }).version;
    expect((await answer('Q-2', 'USD', version)).structuredContent).toMatchObject({ answer: 'USD' });
  });

  it('returns errors as tool results instead of failing the session', async () => {
    const s = await open('claude-code');
    const missing = await call(s, 'pb_task', { action: 'start' });
    expect(missing.isError).toBe(true);
    expect(errorOf(missing)).toMatchObject({ code: 'VALIDATION' });
    expect(errorOf(missing).message).toMatch(/task_id/);

    const unknown = await call(s, 'pb_task', { action: 'start', task_id: 'T-42', expected_version: 0 });
    expect(errorOf(unknown).code).toBe('NOT_FOUND');

    const badRef = await call(s, 'pb_task', { action: 'start', task_id: 'D-1', expected_version: 0 });
    expect(badRef.isError).toBe(true);

    // The session still works afterwards.
    expect((await call(s, 'pb_get_status')).isError).toBeFalsy();
  });

  it('searches and reports stale memory', async () => {
    const s = await open('claude-code');
    const p = await ok<{ target: string }>(s, 'pb_memory', { action: 'propose', kind: 'fact', summary: 'Login uses GitHub OAuth', source_path: 'package.json' });
    const found = await ok<{ hits: Array<{ ref: string; status: string }> }>(s, 'pb_memory', { action: 'search', query: 'oauth login' });
    expect(found.hits.find((h) => h.ref === p.target)?.status).toBe('proposed');
    const stale = await ok<{ freshness: unknown; stale: unknown[] }>(s, 'pb_memory', { action: 'check_stale' });
    expect(stale.stale).toEqual([]);
  });

  it('records evidence and finishes through the gate; review stays with a person', async () => {
    const s = await open('claude-code');
    const a = await ok<{ ref: string; version: number }>(s, 'pb_task', { action: 'create', title: 'Schema', acceptance_criteria: ['migration runs'], ready: true });
    const b = await ok<{ ref: string; version: number }>(s, 'pb_task', {
      action: 'create',
      title: 'Payments',
      acceptance_criteria: ['refunds work', 'tests pass'],
      ready: true,
      depends_on: [a.ref],
      requires_review: true,
    });

    // Dependency not done yet.
    const early = await call(s, 'pb_task', { action: 'start', task_id: b.ref, expected_version: b.version });
    expect(errorOf(early).code).toBe('GATE_FAILED');

    // A cycle is refused.
    const cycle = await call(s, 'pb_task', { action: 'update', task_id: a.ref, expected_version: a.version, add_depends_on: [b.ref] });
    expect(errorOf(cycle).code).toBe('DEPENDENCY_CYCLE');

    const startedA = await ok<{ task: { version: number } }>(s, 'pb_task', { action: 'start', task_id: a.ref, expected_version: a.version });
    const noEvidence = await call(s, 'pb_task', { action: 'finish', task_id: a.ref, expected_version: startedA.task.version });
    expect(errorOf(noEvidence).code).toBe('GATE_FAILED');
    expect((noEvidence.structuredContent as { error: { details: { unmet: string[] } } }).error.details.unmet).toEqual(['no evidence for criterion 1: migration runs']);
    const proved = await ok<{ gate: { passed: boolean } }>(s, 'pb_task', { action: 'submit_evidence', task_id: a.ref, kind: 'command', summary: 'pnpm db:migrate ok' });
    expect(proved.gate.passed).toBe(true);
    const doneA = await ok<{ task: { status: string } }>(s, 'pb_task', { action: 'finish', task_id: a.ref, expected_version: startedA.task.version });
    expect(doneA.task.status).toBe('done');

    const startedB = await ok<{ task: { version: number } }>(s, 'pb_task', { action: 'start', task_id: b.ref, expected_version: b.version });
    await ok(s, 'pb_task', { action: 'submit_evidence', task_id: b.ref, kind: 'test', summary: 'refund tests pass', criteria: [1, 2] });
    const finished = await ok<{ task: { status: string }; pendingReview: string; message: string }>(s, 'pb_task', {
      action: 'finish',
      task_id: b.ref,
      expected_version: startedB.task.version,
    });
    expect(finished.task.status).toBe('in_review');
    expect(finished.pendingReview).toBe('A-1');
    expect(finished.message).toMatch(/cannot complete it yourself/);

    // No MCP path completes the review.
    const current = await ok<{ next: { inReview: Array<{ ref: string; version: number }> } }>(s, 'pb_get_status');
    const version = current.next.inReview[0]!.version;
    expect(errorOf(await call(s, 'pb_task', { action: 'update', task_id: b.ref, expected_version: version, status: 'done' })).code).toBe('REVIEW_REQUIRED');
    expect(errorOf(await call(s, 'pb_task', { action: 'finish', task_id: b.ref, expected_version: version })).code).toBe('INVALID_TRANSITION');
    expect((await call(s, 'pb_task', { action: 'update', task_id: b.ref, expected_version: version, requires_review: false })).isError).toBe(true);
    const status = await ok<{ pendingApprovals: Array<{ ref: string; summary: string }> }>(s, 'pb_get_status');
    expect(status.pendingApprovals).toEqual([{ ref: 'A-1', summary: 'Review T-2: Payments', requestedBy: 'agent:claude-code' }]);
  });

  it('reports an uninitialized project clearly', async () => {
    const empty = tempDir();
    try {
      const s = await connect(empty, 'claude-code');
      try {
        const r = await call(s, 'pb_get_status');
        expect(r.isError).toBe(true);
        expect(errorOf(r).code).toBe('NOT_INITIALIZED');
      } finally {
        await s.close();
      }
    } finally {
      removeDir(empty);
    }
  });
});

describe('project guard', () => {
  let root: string;
  let other: string;
  beforeEach(() => {
    root = tempDir();
    other = tempDir();
    makeTsApp(root);
    initProject(root).ctx.close();
  });
  afterEach(() => {
    removeDir(root);
    removeDir(other);
  });

  /** A client that reports workspace roots, like an editor would. */
  async function connectWithRoots(roots: () => string[]) {
    const server = createServer({ root, agent: 'codex' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'editor', version: '1.0.0' }, { capabilities: { roots: { listChanged: true } } });
    client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: roots().map((r) => ({ uri: pathToFileURL(r).href })) }));
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return {
      client,
      close: async () => {
        await client.close();
        await server.close();
      },
    };
  }

  const projectName = () => {
    const c = openProject(root);
    try {
      return { name: c.projectName, uid: c.uid };
    } finally {
      c.close();
    }
  };

  it('names the project in its instructions and in every answer', async () => {
    const s = await connect(root, 'codex');
    try {
      const { name } = projectName();
      expect(s.client.getInstructions()).toContain(`"${name}"`);
      const r = await call(s, 'pb_get_status');
      expect(r.content.at(-1)?.text).toBe(`[ProjectBrain project: ${name}]`);
      expect(s.client.getInstructions()).not.toContain('Write the rules');
    } finally {
      await s.close();
    }
  });

  it('tells agents the record language in its instructions', async () => {
    const c = openProject(root);
    try {
      setRecordLanguage(c, 'tr', 'cli:user');
    } finally {
      c.close();
    }
    const s = await connect(root, 'codex');
    try {
      expect(s.client.getInstructions()).toContain('in Turkish (tr)');
    } finally {
      await s.close();
    }
  });

  it('refuses a call for another project and changes nothing', async () => {
    const s = await connect(root, 'codex');
    try {
      const { name, uid } = projectName();
      const r = await call(s, 'pb_task', { action: 'create', title: 'Wrong place', project: 'some-other-project' });
      expect(r.isError).toBe(true);
      expect(errorOf(r).code).toBe('PROJECT_MISMATCH');
      expect(errorOf(r).message).toContain(name);
      const c = openProject(root);
      try {
        expect(getStatus(c).tasks.backlog).toBe(0);
      } finally {
        c.close();
      }
      await ok(s, 'pb_task', { action: 'create', title: 'Right place', project: name.toUpperCase() });
      await ok(s, 'pb_get_status', { project: uid });
    } finally {
      await s.close();
    }
  });

  it('refuses every tool when the workspace is another directory, and follows root changes', async () => {
    let roots = [other];
    const s = await connectWithRoots(() => roots);
    try {
      const r = await call(s, 'pb_get_context');
      expect(errorOf(r).code).toBe('PROJECT_MISMATCH');
      expect(errorOf(r).message).toContain('your workspace is');

      // The workspace now includes the project (here: its parent folder).
      roots = [join(root, '..')];
      await s.client.sendRootsListChanged();
      await new Promise((r) => setTimeout(r, 20));
      await ok(s, 'pb_get_status');

      roots = [join(root, '.github')];
      await s.client.sendRootsListChanged();
      await new Promise((r) => setTimeout(r, 20));
      await ok(s, 'pb_get_status');
    } finally {
      await s.close();
    }
  });
});

describe('a database that came with the repository', () => {
  it('gives agents nothing from it', async () => {
    const root = tempDir();
    const previousHome = process.env.PROJECTBRAIN_HOME;
    try {
      makeTsApp(root);
      process.env.PROJECTBRAIN_HOME = join(root, 'their-home');
      initProject(root).ctx.close();
      process.env.PROJECTBRAIN_HOME = join(root, 'my-home');
      const s = await connect(root, 'codex');
      try {
        expect(s.client.getInstructions()).toContain('was not created on this computer');
        for (const tool of ['pb_get_context', 'pb_get_status']) expect(errorOf(await call(s, tool)).code).toBe('FOREIGN_DATABASE');
      } finally {
        await s.close();
      }
    } finally {
      process.env.PROJECTBRAIN_HOME = previousHome;
      removeDir(root);
    }
  });
});

describe('linked projects over MCP', () => {
  it('offers no way to add or remove links', async () => {
    const root = tempDir();
    try {
      makeTsApp(root);
      initProject(root).ctx.close();
      const s = await connect(root, 'codex');
      try {
        const { tools } = await s.client.listTools();
        // Agents may read linked projects through pb_get_context, but no tool or action changes links.
        expect(tools.map((t) => t.name).join(' ')).not.toMatch(/link/i);
        const actions = tools.flatMap((t) => ((t.inputSchema.properties?.action as { enum?: string[] } | undefined)?.enum ?? []));
        expect(actions.join(' ')).not.toMatch(/link/i);
        expect(tools.every((t) => !Object.keys(t.inputSchema.properties ?? {}).some((k) => /link/i.test(k)))).toBe(true);
      } finally {
        await s.close();
      }
    } finally {
      removeDir(root);
    }
  });
});
