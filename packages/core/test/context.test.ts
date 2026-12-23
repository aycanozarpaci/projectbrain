import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProposalResult } from '@projectbrain/shared';
import { reject, type HumanConfirmation } from '../src/trusted/index.js';
import { approve } from './approve.js';
import { proposeDecision, proposeMemory, proposeRule } from '../src/proposals.js';
import { addTask, moveTask } from '../src/tasks.js';
import { addQuestion } from '../src/questions.js';
import { initProject } from '../src/project-service.js';
import { estimateTokens, getBriefContext, getContext } from '../src/context-engine.js';
import { search, toFtsQuery } from '../src/search.js';
import { addHandoff, listHandoffs } from '../src/handoff.js';
import {
  addSessionHook,
  codexServerBlock,
  hookCommand,
  instructionSection,
  isOurHook,
  mcpRegistration,
  removeCodexConfig,
  removeSection,
  removeSessionHooks,
  SECTION_END,
  SECTION_START,
  upsertCodexConfig,
  upsertSection,
} from '../src/integration.js';
import type { ProjectContext } from '../src/context.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };
const approved = (ctx: ProjectContext, p: ProposalResult) => approve(ctx, Number(p.approval.ref.slice(2)), human);

describe('context engine', () => {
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

  it('includes only approved knowledge and says what waits for approval', () => {
    approved(ctx, proposeRule(ctx, { text: 'Never edit generated migrations by hand', severity: 'mandatory' }, 'cli:user'));
    approved(ctx, proposeDecision(ctx, { title: 'Use SQLite', decision: 'Store memory in a local SQLite file' }, 'agent:codex'));
    proposeDecision(ctx, { title: 'Use Postgres', decision: 'Move everything to a server' }, 'agent:codex');

    const r = getContext(ctx, {});
    expect(r.markdown).toContain('R-1** MANDATORY: Never edit generated migrations by hand');
    expect(r.markdown).toContain('D-1** Use SQLite');
    expect(r.markdown).not.toContain('Postgres');
    expect(r.warnings.join(' ')).toMatch(/1 proposal waits for human approval/);
  });

  it('never drops mandatory rules or the task, even over budget', () => {
    for (let i = 0; i < 12; i++) {
      approved(ctx, proposeRule(ctx, { text: `Mandatory rule number ${i} ${'x'.repeat(200)}`, severity: 'mandatory' }, 'cli:user'));
    }
    for (let i = 0; i < 20; i++) {
      approved(ctx, proposeDecision(ctx, { title: `Decision ${i}`, decision: 'y'.repeat(300) }, 'cli:user'));
    }
    const task = addTask(ctx, { title: 'Add login', acceptanceCriteria: ['tests pass'] }, 'cli:user');
    const r = getContext(ctx, { taskId: 1, maxTokens: 256 });
    expect(r.mandatoryOverBudget).toBe(true);
    const rules = r.sections.find((s) => s.name === 'rules');
    expect(rules?.items).toHaveLength(12);
    expect(r.sections.find((s) => s.name === 'task')?.items[0]?.ref).toBe(task.ref);
    expect(r.sections.find((s) => s.name === 'decisions')?.omitted).toBe(20);
    expect(r.truncated).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/more than the budget/);
  });

  it('keeps optional sections within the budget', () => {
    for (let i = 0; i < 40; i++) {
      approved(ctx, proposeDecision(ctx, { title: `Decision ${i}`, decision: 'z'.repeat(200) }, 'cli:user'));
    }
    const r = getContext(ctx, { maxTokens: 1000 });
    expect(r.mandatoryOverBudget).toBe(false);
    expect(r.tokens.estimated).toBeLessThanOrEqual(1000 + 100);
    const d = r.sections.find((s) => s.name === 'decisions');
    expect(d?.items.length).toBeGreaterThan(0);
    expect((d?.items.length ?? 0) + (d?.omitted ?? 0)).toBe(40);
  });

  it('includes mandatory rules even when other sections are requested', () => {
    approved(ctx, proposeRule(ctx, { text: 'Run tests before finishing', severity: 'mandatory' }, 'cli:user'));
    approved(ctx, proposeDecision(ctx, { title: 'Use SQLite', decision: 'local file' }, 'cli:user'));
    const r = getContext(ctx, { sections: ['questions'] });
    expect(r.markdown).toContain('Run tests before finishing');
    expect(r.markdown).not.toContain('Use SQLite');
    expect(r.warnings.join(' ')).toMatch(/always included/);
  });

  it('puts the current task, its blockers and its handoff notes in front', () => {
    addTask(ctx, { title: 'Add login', description: 'OAuth via GitHub', acceptanceCriteria: ['login works'], status: 'ready' }, 'cli:user');
    addTask(ctx, { title: 'Unrelated', status: 'ready' }, 'cli:user');
    addQuestion(ctx, { text: 'Which OAuth scopes do we need?', blocking: true, taskId: 1 }, 'agent:codex');
    addHandoff(ctx, { text: 'Callback route is half done', taskId: 1 }, 'agent:claude-code');
    addHandoff(ctx, { text: 'Notes for the other task', taskId: 2 }, 'agent:codex');
    const r = getContext(ctx, { taskId: 1 });
    expect(r.task?.ref).toBe('T-1');
    expect(r.markdown).toContain('login works');
    expect(r.markdown).toContain('blocking question on T-1');
    expect(r.markdown).toContain('Callback route is half done');
    expect(r.markdown).not.toContain('Notes for the other task');
  });

  it('marks stale memory and warns about it', () => {
    approved(ctx, proposeMemory(ctx, { kind: 'fact', summary: 'Next.js app router is used', sourcePath: 'package.json' }, 'cli:user'));
    writeFileSync(join(root, 'package.json'), '{"name":"changed"}');
    const r = getContext(ctx, {});
    expect(r.markdown).toMatch(/Next\.js app router is used \[stale/);
    expect(r.warnings.join(' ')).toMatch(/stale/);
  });

  it('warns when the task has no acceptance criteria', () => {
    addTask(ctx, { title: 'Vague task' }, 'cli:user');
    expect(getContext(ctx, { taskId: 1 }).warnings.join(' ')).toMatch(/no acceptance criteria/);
  });

  it('gives a short brief for session start', () => {
    approved(ctx, proposeRule(ctx, { text: 'Never commit secrets', severity: 'mandatory' }, 'cli:user'));
    const t = addTask(ctx, { title: 'Add login', status: 'ready' }, 'cli:user');
    moveTask(ctx, 1, 'in_progress', t.version, 'cli:user');
    proposeRule(ctx, { text: 'pending one' }, 'agent:codex');
    const brief = getBriefContext(ctx);
    expect(brief).toContain('Never commit secrets');
    expect(brief).toContain('T-1');
    expect(brief).toMatch(/pb_get_context/);
    expect(estimateTokens(brief)).toBeLessThan(600);
  });

  it('tells the agent to fill an empty project by itself, until there is work or a proposal', () => {
    const ask = 'Fill it now, at the start of this session, without waiting to be asked.';
    expect(getBriefContext(ctx)).toContain(ask);
    expect(getContext(ctx, {}).markdown).toContain(ask);
    // A proposal that waits for the person is a start: the next session does not do it again.
    proposeRule(ctx, { text: 'Never commit secrets' }, 'agent:codex');
    expect(getBriefContext(ctx)).not.toContain(ask);
    expect(getContext(ctx, {}).markdown).not.toContain(ask);
    // Keeping the records is the agent's job in every session.
    expect(getBriefContext(ctx)).toContain('Keep the records here yourself, without being asked.');
  });

  it('rejects an invalid budget', () => {
    expect(() => getContext(ctx, { maxTokens: 10 })).toThrow();
  });
});

describe('search and handoff', () => {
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

  it('finds entities by words, hiding inactive ones unless asked', () => {
    approved(ctx, proposeDecision(ctx, { title: 'Use SQLite', decision: 'Store memory in a local database file' }, 'cli:user'));
    // A pending proposal is found with its status, so agents do not propose it twice.
    proposeDecision(ctx, { title: 'Database server', decision: 'Postgres database' }, 'agent:codex');
    const rejected = proposeDecision(ctx, { title: 'Database in the cloud', decision: 'hosted database' }, 'agent:codex');
    reject(ctx, Number(rejected.approval.ref.slice(2)), 'no', human);
    addTask(ctx, { title: 'Migrate the database schema' }, 'cli:user');
    addHandoff(ctx, { text: 'Database migration half done' }, 'agent:codex');

    const refs = search(ctx, { query: 'database' }).map((h) => h.ref);
    expect(refs).toEqual(expect.arrayContaining(['D-1', 'T-1', 'H-1']));
    expect(search(ctx, { query: 'database' }).find((h) => h.ref === 'D-2')?.status).toBe('proposed');
    expect(refs).not.toContain('D-3');
    expect(search(ctx, { query: 'database', includeInactive: true }).map((h) => h.ref)).toContain('D-3');
    expect(search(ctx, { query: 'database', types: ['task'] }).map((h) => h.ref)).toEqual(['T-1']);
  });

  it('treats query text as words, not FTS syntax', () => {
    expect(toFtsQuery('(") OR * - ^')).toBeNull();
    expect(toFtsQuery('NEAR(foo "bar") OR baz*')).toBe('"near"* OR "foo"* OR "bar"* OR "baz"*');
    expect(search(ctx, { query: '"); DROP TABLE tasks; --' })).toEqual([]);
  });

  it('lists handoff notes per task and project-wide', () => {
    addTask(ctx, { title: 'A' }, 'cli:user');
    addHandoff(ctx, { text: 'task note', taskId: 1 }, 'agent:codex');
    addHandoff(ctx, { text: 'project note' }, 'agent:codex');
    expect(listHandoffs(ctx).map((n) => n.text)).toEqual(['project note', 'task note']);
    expect(listHandoffs(ctx, { taskId: 1 }).map((n) => n.text)).toEqual(['task note']);
    expect(listHandoffs(ctx, { taskId: null }).map((n) => n.text)).toEqual(['project note']);
    expect(() => addHandoff(ctx, { text: 'x', taskId: 99 }, 'agent:codex')).toThrow(/T-99/);
  });
});

describe('agent integration helpers', () => {
  it('adds, replaces and removes only the managed section', () => {
    const original = '# My rules\n\nBe nice.\n';
    const once = upsertSection(original);
    expect(once.startsWith(original.trimEnd())).toBe(true);
    expect(once).toContain(SECTION_START);
    expect(upsertSection(once)).toBe(once);
    const updated = upsertSection(once, `${SECTION_START}\nnew text\n${SECTION_END}`);
    expect(updated).toContain('new text');
    expect(updated).not.toContain('pb_get_context');
    expect(removeSection(once)).toEqual({ content: original, removed: true });
    expect(removeSection(upsertSection(null))).toEqual({ content: null, removed: true });
    expect(removeSection(original)).toEqual({ content: original, removed: false });
  });

  it('keeps CRLF line endings', () => {
    const crlf = '# Rules\r\n\r\nBe nice.\r\n';
    expect(upsertSection(crlf).split('\n').every((l, i, all) => i === all.length - 1 || l.endsWith('\r'))).toBe(true);
  });

  it('tells agents they cannot approve', () => {
    expect(instructionSection()).toMatch(/cannot approve/);
  });

  it('adds the SessionStart hook idempotently and removes only its own', () => {
    const other = { matcher: 'startup', hooks: [{ type: 'command', command: 'echo hi' }] };
    const settings = { permissions: { allow: ['Bash(ls)'] }, hooks: { SessionStart: [other], Stop: [] } };
    const cmd = hookCommand('C:\\tools\\projectbrain\\dist\\bin.js');
    expect(cmd).toBe('node "C:/tools/projectbrain/dist/bin.js" context --brief --hook projectbrain');
    expect(isOurHook(cmd)).toBe(true);
    // A CLI in a folder without "projectbrain" in its path is still recognized by the marker.
    const elsewhere = hookCommand('D:\\clones\\pb\\apps\\cli\\dist\\bin.js');
    expect(isOurHook(elsewhere)).toBe(true);
    expect(addSessionHook(addSessionHook({}, elsewhere), elsewhere)).toEqual(addSessionHook({}, elsewhere));
    expect(removeSessionHooks(addSessionHook({}, elsewhere)).removed).toBe(1);
    // Hooks written before the marker existed are still recognized by path.
    expect(isOurHook('node "C:/tools/projectbrain/dist/bin.js" context --brief')).toBe(true);
    expect(isOurHook('echo context --brief')).toBe(false);

    const added = addSessionHook(settings, cmd);
    expect(addSessionHook(added, cmd)).toEqual(added);
    expect((added.hooks as { SessionStart: unknown[] }).SessionStart).toHaveLength(2);
    expect(added.permissions).toEqual(settings.permissions);

    const { settings: removed, removed: n } = removeSessionHooks(added);
    expect(n).toBe(1);
    expect(removed).toEqual(settings);
    expect(removeSessionHooks(addSessionHook({}, cmd)).settings).toEqual({});
  });

  it('registers per project: Claude with local scope, Codex in the project config, never globally', () => {
    const codex = mcpRegistration('codex', 'C:\\pb\\bin.js', 'D:\\repo').join('\n');
    expect(codex).not.toMatch(/^codex mcp add/m);
    expect(codex).toContain('[mcp_servers.projectbrain]');
    expect(codex).toContain('args = ["C:/pb/bin.js", "mcp", "--root", "D:/repo", "--agent", "codex"]');
    expect(mcpRegistration('claude', '/pb/bin.js', '/repo')[1]).toContain('--scope local projectbrain -- node "/pb/bin.js" mcp');
  });

  it('manages the Codex project config block and keeps everything else', () => {
    const block = codexServerBlock('C:\\pb\\bin.js', 'D:\\my "repo"');
    const own = 'model = "o4"\r\n\r\n[mcp_servers.other]\r\ncommand = "x"\r\n';
    const added = upsertCodexConfig(own, block);
    expect(added.startsWith('model = "o4"\r\n\r\n[mcp_servers.other]')).toBe(true);
    expect(added).toContain('\r\n[mcp_servers.projectbrain]\r\n');
    expect(upsertCodexConfig(added, block)).toBe(added);
    expect(removeCodexConfig(added)).toEqual({ content: own, removed: true });
    expect(removeCodexConfig(upsertCodexConfig(null, block))).toEqual({ content: null, removed: true });
    // A server the person defined themselves, or a broken file, is never overwritten.
    expect(() => upsertCodexConfig('[mcp_servers.projectbrain]\ncommand = "mine"\n', block)).toThrow(/outside the ProjectBrain markers/);
    expect(() => upsertCodexConfig('this is = = not toml', block)).toThrow(/not valid TOML/);
  });

  it('names the project in the instruction section', () => {
    expect(instructionSection('other-app')).toContain('ProjectBrain project `other-app`');
    expect(instructionSection('a`b"c\nd')).toContain('project `abcd`');
    expect(instructionSection()).not.toContain('PROJECT_MISMATCH');
  });
});
