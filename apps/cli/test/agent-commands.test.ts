import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ContextResult, SearchHit, TaskView } from '@projectbrain/shared';
import { estimateTokens, openProject, tokenSavings } from '@projectbrain/core';
import { makeTsApp, removeDir, tempDir, writeFiles } from '../../../packages/core/test/helpers.js';
import { BIN, run, scriptedPrompter, spawnCli } from './helpers.js';
import { assertLastingInstall } from '../src/commands/agents.js';

const typeShownCode = (q: string) => /Type (\w+)/.exec(q)?.[1] ?? '';

describe('context, search and handoff commands', () => {
  let root: string;
  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    expect((await run(root, ['init'])).code).toBe(0);
  });
  afterEach(() => removeDir(root));

  it('prints the same context an agent gets', async () => {
    await run(root, ['rules', 'propose', 'Never commit secrets', '--json']);
    expect((await run(root, ['review', 'approve', 'A-1'], scriptedPrompter([typeShownCode]))).code).toBe(0);
    await run(root, ['tasks', 'add', 'Add login', '--criteria', 'login works', '--ready']);
    await run(root, ['handoff', 'add', 'Callback route half done', '--task', 'T-1', '--as', 'agent:codex']);

    const human = await run(root, ['context', '--task', 'T-1']);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain('MANDATORY: Never commit secrets');
    expect(human.stdout).toContain('login works');
    expect(human.stdout).toContain('Callback route half done');

    const json = ContextResult.parse(JSON.parse((await run(root, ['context', '--json', '--max-tokens', '300'])).stdout));
    expect(json.tokens.budget).toBe(300);
    expect((await run(root, ['context', '--max-tokens', '5'])).code).toBe(1);
    expect((await run(root, ['context', '--sections', 'nonsense'])).code).toBe(1);
  });

  it('searches and lists handoff notes', async () => {
    await run(root, ['tasks', 'add', 'Migrate the database schema']);
    await run(root, ['handoff', 'add', 'Database migration is half done']);
    const hits = SearchHit.array().parse(JSON.parse((await run(root, ['search', 'database', '--json'])).stdout));
    expect(hits.map((h) => h.ref).sort()).toEqual(['H-1', 'T-1']);
    expect((await run(root, ['search', 'database', '--types', 'task'])).stdout).toMatch(/^T-1/);
    expect((await run(root, ['handoff'])).stdout).toContain('Database migration is half done');
  });

  it('gives a brief for the session-start hook, and nothing outside a project', () => {
    const brief = spawnCli(root, ['context', '--brief']);
    expect(brief.code).toBe(0);
    expect(brief.stdout).toContain('pb_get_context');
    // Run by hand it costs no agent anything; run by the installed hook it is counted as a cost.
    const hook = spawnCli(root, ['context', '--brief', '--hook', 'projectbrain']);
    expect(hook.stdout).toBe(brief.stdout);
    const ctx = openProject(root);
    try {
      expect(tokenSavings(ctx)).toMatchObject({ deliveries: 1, contexts: 0, briefs: 1, savedTokens: 0 });
      expect(tokenSavings(ctx).deliveredTokens).toBe(estimateTokens(hook.stdout));
    } finally {
      ctx.close();
    }

    const elsewhere = tempDir();
    try {
      const r = spawnCli(elsewhere, ['context', '--brief']);
      expect(r).toEqual({ code: 0, stdout: '', stderr: '' });
      expect(spawnCli(elsewhere, ['context']).code).toBe(2);
    } finally {
      removeDir(elsewhere);
    }
  });
});

describe('agents install / uninstall', () => {
  let root: string;
  const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    expect((await run(root, ['init'])).code).toBe(0);
  });
  afterEach(() => removeDir(root));

  it('writes nothing without confirmation', async () => {
    const before = read('AGENTS.md');
    const piped = await run(root, ['agents', 'install', '--codex']);
    expect(piped.code).toBe(3);
    expect(piped.stdout).toContain('+ ## ProjectBrain');
    expect(read('AGENTS.md')).toBe(before);

    const dry = await run(root, ['agents', 'install', '--claude', '--hook', '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain('Dry run');
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(false);
    expect(existsSync(join(root, '.claude/settings.local.json'))).toBe(false);

    const declined = await run(root, ['agents', 'install', '--claude'], scriptedPrompter(['n']));
    expect(declined.stdout).toContain('Cancelled');
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(false);

    expect((await run(root, ['agents', 'install'])).code).toBe(1);
    expect((await run(root, ['agents', 'install', '--codex', '--hook', '--yes'])).code).toBe(1);
  });

  it('adds marked sections and a hook, and removes exactly what it added', async () => {
    const agentsBefore = read('AGENTS.md');
    const settingsBefore = { permissions: { allow: ['Bash(ls)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] } };
    writeFileSync(join(root, '.claude-placeholder'), '');
    const settingsPath = join(root, '.claude/settings.local.json');
    await import('node:fs').then((fs) => fs.mkdirSync(join(root, '.claude'), { recursive: true }));
    writeFileSync(settingsPath, JSON.stringify(settingsBefore));

    const r = await run(root, ['agents', 'install', '--claude', '--codex', '--hook'], scriptedPrompter(['y']));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('claude mcp add --transport stdio --scope local projectbrain -- node');
    expect(r.stdout).not.toMatch(/codex mcp add/);
    // Codex gets a project-scoped server, so sessions in other repositories never see it.
    const codexConfig = read('.codex/config.toml');
    expect(codexConfig).toContain('[mcp_servers.projectbrain]');
    expect(codexConfig).toMatch(/"--agent", "codex"\]/);
    expect(read('AGENTS.md')).toMatch(/ProjectBrain project `[^`]+`/);

    expect(read('AGENTS.md').startsWith(agentsBefore.trimEnd())).toBe(true);
    expect(read('AGENTS.md')).toContain('<!-- projectbrain:start');
    expect(read('CLAUDE.md')).toContain('pb_get_context');
    const settings = JSON.parse(read('.claude/settings.local.json'));
    expect(settings.permissions).toEqual(settingsBefore.permissions);
    expect(settings.hooks.Stop).toEqual(settingsBefore.hooks.Stop);
    expect(settings.hooks.SessionStart[0].hooks[0].command).toMatch(/^node ".*\/bin\.js" context --brief --hook projectbrain$/);

    // The hook command actually runs.
    const hook = spawnCli(root, ['context', '--brief']);
    expect(hook.code).toBe(0);

    const again = await run(root, ['agents', 'install', '--claude', '--codex', '--hook', '--yes']);
    expect(again.stdout).toContain('Nothing to change');

    const removed = await run(root, ['agents', 'uninstall', '--yes']);
    expect(removed.code).toBe(0);
    expect(read('AGENTS.md')).toBe(agentsBefore);
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(false);
    expect(existsSync(join(root, '.codex/config.toml'))).toBe(false);
    expect(JSON.parse(read('.claude/settings.local.json'))).toEqual(settingsBefore);
  });

  it('can connect agents without touching any instruction file', async () => {
    writeFileSync(join(root, 'CLAUDE.md'), '# Team notes\r\nKeep this exactly.\r\n');
    const docs = () => ({ claude: read('CLAUDE.md'), agents: read('AGENTS.md'), gemini: existsSync(join(root, 'GEMINI.md')) });
    const before = docs();

    const dry = await run(root, ['agents', 'install', '--claude', '--codex', '--gemini', '--hook', '--no-instructions', '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.stdout).not.toMatch(/--- (CLAUDE|AGENTS|GEMINI)\.md/);
    expect(dry.stdout).toContain('--- .codex/config.toml (create)');
    expect(dry.stdout).toContain('--- .claude/settings.local.json (create)');

    const r = await run(root, ['agents', 'install', '--claude', '--codex', '--hook', '--no-instructions', '--yes']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Instruction files are left untouched (--no-instructions).');
    expect(docs()).toEqual(before);
    expect(read('.codex/config.toml')).toContain('[mcp_servers.projectbrain]');
    expect(read('.claude/settings.local.json')).toContain('--hook projectbrain');
    expect(r.stdout).toContain('claude mcp add --transport stdio --scope local projectbrain');

    // Gemini CLI has a project file for the server too, and other settings in it stay.
    writeFiles(root, { '.gemini/settings.json': JSON.stringify({ theme: 'Dark', mcpServers: { other: { command: 'x' } } }) });
    const gemini = await run(root, ['agents', 'install', '--gemini', '--no-instructions', '--yes']);
    expect(gemini.code).toBe(0);
    const settings = JSON.parse(read('.gemini/settings.json'));
    expect(settings).toMatchObject({ theme: 'Dark', mcpServers: { other: { command: 'x' }, projectbrain: { command: 'node' } } });
    expect(settings.mcpServers.projectbrain.args.slice(-2)).toEqual(['--agent', 'gemini-cli']);
    expect((await run(root, ['agents', 'install', '--gemini', '--no-instructions', '--yes'])).stdout).toContain('Nothing to change');
    expect(docs()).toEqual(before);
    expect((await run(root, ['agents', 'uninstall', '--gemini', '--yes'])).code).toBe(0);
    expect(JSON.parse(read('.gemini/settings.json'))).toEqual({ theme: 'Dark', mcpServers: { other: { command: 'x' } } });
  });

  it('says when an earlier install left a section that --no-instructions keeps', async () => {
    expect((await run(root, ['agents', 'install', '--codex', '--yes'])).code).toBe(0);
    const agents = read('AGENTS.md');
    const r = await run(root, ['agents', 'install', '--codex', '--no-instructions', '--yes']);
    expect(r.stdout).toContain('AGENTS.md still holds a ProjectBrain section from an earlier install; "agents uninstall" removes it.');
    expect(read('AGENTS.md')).toBe(agents);
  });

  it('refuses to touch invalid settings JSON', async () => {
    await import('node:fs').then((fs) => fs.mkdirSync(join(root, '.claude'), { recursive: true }));
    writeFileSync(join(root, '.claude/settings.local.json'), '{ broken');
    const r = await run(root, ['agents', 'install', '--claude', '--hook', '--yes']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('not valid JSON');
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(false);
  });
});

describe('projectbrain mcp (real stdio process)', () => {
  let root: string;
  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    expect((await run(root, ['init'])).code).toBe(0);
  });
  afterEach(() => removeDir(root));

  it('serves MCP on stdout and shares one source of truth with the CLI', async () => {
    await run(root, ['tasks', 'add', 'Made in the CLI', '--ready']);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, 'mcp', '--root', root, '--agent', 'claude-code', '--home', process.env.PROJECTBRAIN_HOME!],
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()?.name).toBe('projectbrain');
      const status = (await client.callTool({ name: 'pb_get_status', arguments: {} })) as unknown as { structuredContent: { next: { ready: Array<{ title: string }> } } };
      expect(status.structuredContent.next.ready.map((t) => t.title)).toEqual(['Made in the CLI']);
      await client.callTool({ name: 'pb_task', arguments: { action: 'create', title: 'Made over MCP' } });
    } finally {
      await client.close();
    }
    expect(stderr).toBe('');

    const tasks = TaskView.array().parse(JSON.parse((await run(root, ['tasks', '--json'])).stdout));
    expect(tasks.map((t) => [t.title, t.createdBy])).toEqual([
      ['Made in the CLI', 'cli:user'],
      ['Made over MCP', 'agent:claude-code'],
    ]);
  });
});

describe('agents doctor', () => {
  let root: string;
  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    expect((await run(root, ['init'])).code).toBe(0);
  });
  afterEach(() => removeDir(root));

  it("reads Claude Code's settings without changing them and tells how to fix a missing registration", async () => {
    const file = join(root, 'claude.json');
    const content = JSON.stringify({ projects: { [root.replace(/\\/g, '/')]: { mcpServers: {} } } });
    writeFileSync(file, content);
    const r = await run(root, ['agents', 'doctor', '--claude-config', file]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('WARN');
    expect(r.stdout).toContain('get no ProjectBrain tools');
    expect(r.stdout).toContain('claude mcp add --transport stdio --scope local projectbrain');
    expect(readFileSync(file, 'utf8')).toBe(content);

    writeFileSync(file, JSON.stringify({ projects: { [root]: { mcpServers: { projectbrain: { args: ['mcp', '--root', root] } } } } }));
    const ok = JSON.parse((await run(root, ['agents', 'doctor', '--claude-config', file, '--json'])).stdout) as { findings: Array<{ level: string }> };
    expect(ok.findings.map((f) => f.level)).toEqual(['ok']);

    const missing = await run(root, ['agents', 'doctor', '--claude-config', join(root, 'nope.json')]);
    expect(missing.code).toBe(0);
    expect(missing.stdout).toContain('was not found');
  });
});
describe('agent setup from npx', () => {
  it('refuses to store a path inside npx\'s temporary cache', () => {
    expect(() => assertLastingInstall('C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\a1b2\\node_modules\\projectbrain\\dist\\bin.js')).toThrow(/temporary cache/);
    expect(() => assertLastingInstall('/home/me/.npm/_npx/a1b2/node_modules/projectbrain/dist/bin.js')).toThrow(/install ProjectBrain globally/i);
    expect(() => assertLastingInstall('/usr/local/lib/node_modules/projectbrain/dist/bin.js')).not.toThrow();
    expect(() => assertLastingInstall('C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\projectbrain\\dist\\bin.js')).not.toThrow();
  });
});
