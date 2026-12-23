import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listRegisteredProjects, openProject, type AgentName } from '@projectbrain/core';
import { makeTsApp, removeDir, tempDir, writeFiles } from '../../../packages/core/test/helpers.js';
import { agentTools, findClaude, programFolders, type AgentTools } from '../src/agent-tools.js';
import { run, scriptedPrompter } from './helpers.js';

const typeShownCode = (q: string) => /Type (\w+)/.exec(q)?.[1] ?? '';

describe('projectbrain setup', () => {
  let root: string;
  let claudeDir: string;
  /** Claude Code's settings file, as its own command would write it. */
  const claudeFile = () => join(claudeDir, '.claude.json');
  const servers = (): Record<string, unknown> =>
    existsSync(claudeFile()) ? Object.fromEntries(Object.entries((JSON.parse(readFileSync(claudeFile(), 'utf8')) as { projects: Record<string, { mcpServers: Record<string, unknown> }> }).projects).map(([p, v]) => [p, v.mcpServers.projectbrain])) : {};

  /** Stands in for the installed agents: it writes the same entries `claude mcp add` does. */
  function fakeTools(found: AgentName[], opts: { fails?: boolean; missing?: boolean } = {}): AgentTools {
    const change = (path: string, server: unknown) => {
      if (opts.fails) return { ok: false, output: 'no such option\nmore' };
      const json = existsSync(claudeFile()) ? (JSON.parse(readFileSync(claudeFile(), 'utf8')) as { projects: Record<string, unknown> }) : { projects: {} };
      json.projects[path] = { mcpServers: server === null ? {} : { projectbrain: server } };
      writeFileSync(claudeFile(), JSON.stringify(json));
      return { ok: true, output: '' };
    };
    return {
      found: () => found,
      claude: () => (opts.missing ? null : { register: (path, bin) => change(path, { command: 'node', args: [bin.replace(/\\/g, '/'), 'mcp', '--root', path] }), unregister: (path) => change(path, null) }),
    };
  }

  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    claudeDir = tempDir();
    vi.stubEnv('CLAUDE_CONFIG_DIR', claudeDir);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    removeDir(root);
    removeDir(claudeDir);
  });

  it('goes from nothing to a connected project with one question', async () => {
    const person = scriptedPrompter(['']);
    const r = await run(root, ['setup', '--no-open'], person, { agentTools: fakeTools(['claude', 'codex']) });
    expect(r).toMatchObject({ code: 0, stderr: '' });
    expect(person.questions).toEqual(['Connect them? [Y/n] ']);
    expect(existsSync(join(root, '.projectbrain/brain.db'))).toBe(true);
    expect(listRegisteredProjects().some((p) => p.root === root)).toBe(true);
    // On Windows an editor may open the folder with the other drive-letter case: both are registered.
    const slashes = root.replace(/\\/g, '/');
    expect(Object.keys(servers()).sort()).toEqual(process.platform === 'win32' ? [slashes[0]!.toUpperCase() + slashes.slice(1), slashes[0]!.toLowerCase() + slashes.slice(1)].sort() : [slashes]);
    expect(readFileSync(join(root, '.claude/settings.local.json'), 'utf8')).toContain('--hook projectbrain');
    expect(readFileSync(join(root, '.codex/config.toml'), 'utf8')).toContain('[mcp_servers.projectbrain]');
    // The person's own documents are not touched, and nobody has to copy a command.
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(false);
    expect(r.stdout).not.toContain('claude mcp add');
    expect(r.stdout).toContain('Connected. Open a new agent session');

    // Running it again changes nothing and asks nothing.
    const again = await run(root, ['setup', '--no-open'], scriptedPrompter([]), { agentTools: fakeTools(['claude', 'codex']) });
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Connected.');
    expect((await run(root, ['agents', 'doctor'])).stdout).not.toContain('WARN');
  });

  it('does not follow a link in the repository to files outside it', async () => {
    const outside = tempDir();
    try {
      writeFileSync(join(outside, 'config.toml'), 'model = "mine"\n');
      // A junction needs no special rights on Windows.
      symlinkSync(outside, join(root, '.codex'), 'junction');
      const r = await run(root, ['setup', '--no-open', '--yes'], undefined, { agentTools: fakeTools(['claude', 'codex']) });
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain('.codex is a link that leads out of this project');
      expect((await run(root, ['agents', 'install', '--codex', '--no-instructions', '--yes'])).stderr).toContain('.codex is a link');
      expect(readFileSync(join(outside, 'config.toml'), 'utf8')).toBe('model = "mine"\n');
      expect(servers()).toEqual({});
      expect(existsSync(join(root, '.claude'))).toBe(false);

      // Uninstall would edit or delete through the same link.
      const block = '# projectbrain:start (managed by `projectbrain agents`; edits inside are overwritten)\n[mcp_servers.projectbrain]\ncommand = "node"\n# projectbrain:end\n';
      writeFileSync(join(outside, 'config.toml'), block);
      expect((await run(root, ['agents', 'uninstall', '--codex', '--yes'])).stderr).toContain('.codex is a link');
      expect(readFileSync(join(outside, 'config.toml'), 'utf8')).toBe(block);
    } finally {
      removeDir(outside);
    }
  });

  it('still follows a link that stays inside the repository, and refuses one to nowhere', async () => {
    mkdirSync(join(root, 'config'));
    symlinkSync(join(root, 'config'), join(root, '.codex'), 'junction');
    expect((await run(root, ['agents', 'install', '--codex', '--no-instructions', '--yes'])).code).not.toBe(0); // not set up yet
    expect((await run(root, ['setup', '--no-open', '--yes'], undefined, { agentTools: fakeTools(['codex']) })).code).toBe(0);
    expect(readFileSync(join(root, 'config/config.toml'), 'utf8')).toContain('[mcp_servers.projectbrain]');

    symlinkSync(join(root, 'missing'), join(root, '.gemini'), 'junction');
    const r = await run(root, ['setup', '--no-open', '--yes'], undefined, { agentTools: fakeTools(['gemini']) });
    expect(r.stderr).toContain('.gemini is a link');
    expect(existsSync(join(root, 'missing'))).toBe(false);
  });

  it('changes nothing for an agent when the person says no, and needs a person or --yes', async () => {
    const no = await run(root, ['setup', '--no-open'], scriptedPrompter(['n']), { agentTools: fakeTools(['claude', 'codex']) });
    expect(no.code).toBe(0);
    expect(no.stdout).toContain('Not connected.');
    expect(servers()).toEqual({});
    expect(existsSync(join(root, '.codex'))).toBe(false);

    const other = tempDir();
    try {
      const piped = await run(other, ['setup'], undefined, { agentTools: fakeTools(['claude']) });
      expect(piped.code).toBe(3);
      expect(readdirSync(other)).toEqual([]);
    } finally {
      removeDir(other);
    }
    const yes = await run(root, ['setup', '--yes', '--claude'], undefined, { agentTools: fakeTools([]) });
    expect(yes.code).toBe(0);
    expect(Object.keys(servers()).length).toBeGreaterThan(0);
    expect(existsSync(join(root, '.codex'))).toBe(false);
  });

  it('continues with earlier records, or puts them aside after the typed code', async () => {
    await run(root, ['init']);
    const before = openProject(root);
    const uid = before.uid;
    before.close();
    await run(root, ['tasks', 'add', 'Old work']);

    const keep = await run(root, ['setup', '--no-open'], scriptedPrompter(['']), { agentTools: fakeTools([]) });
    expect(keep.stdout).toContain('1 tasks, 0 decisions');
    expect((await run(root, ['tasks'])).stdout).toContain('Old work');

    // A wrong code changes nothing; scripts with --yes always keep the records.
    expect((await run(root, ['setup', '--no-open'], scriptedPrompter(['2', 'nope']), { agentTools: fakeTools([]) })).code).toBe(3);
    await run(root, ['setup', '--yes'], undefined, { agentTools: fakeTools([]) });
    expect((await run(root, ['tasks'])).stdout).toContain('Old work');

    const over = await run(root, ['setup', '--no-open'], scriptedPrompter(['x', '2', typeShownCode]), { agentTools: fakeTools([]) });
    expect(over.code).toBe(0);
    const backup = readdirSync(join(root, '.projectbrain')).find((n) => n.startsWith('backup-'))!;
    expect(over.stdout).toContain(`The old records are in .projectbrain/${backup}.`);
    expect(existsSync(join(root, '.projectbrain', backup, 'brain.db'))).toBe(true);
    expect((await run(root, ['tasks'])).stdout).not.toContain('Old work');
    const now = openProject(root);
    expect(now.uid).not.toBe(uid);
    now.close();
    // One project on the dashboard, not the old one next to the new one.
    expect(listRegisteredProjects().filter((p) => p.root === root)).toHaveLength(1);

    // Put back, the old file is asked about like any other that comes from elsewhere.
    writeFileSync(join(root, '.projectbrain/brain.db'), readFileSync(join(root, '.projectbrain', backup, 'brain.db')));
    expect((await run(root, ['tasks'])).code).toBe(3);
  });

  it('does not put records aside while something else has them open', async () => {
    await run(root, ['init']);
    await run(root, ['tasks', 'add', 'In use']);
    const session = openProject(root);
    try {
      const r = await run(root, ['setup', '--no-open'], scriptedPrompter(['2', typeShownCode]), { agentTools: fakeTools([]) });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('is in use, so it was not moved');
      expect(readdirSync(join(root, '.projectbrain')).some((n) => n.startsWith('backup-'))).toBe(false);
    } finally {
      session.close();
    }
    expect((await run(root, ['tasks'])).stdout).toContain('In use');
  }, 20_000);

  it('uses the repository around the folder, and refuses a home folder or a drive', async () => {
    writeFiles(root, { '.git/HEAD': 'ref: refs/heads/main\n', 'packages/a/x.txt': '' });
    expect((await run(join(root, 'packages/a'), ['setup', '--no-open'], scriptedPrompter([]), { agentTools: fakeTools([]) })).code).toBe(0);
    expect(existsSync(join(root, '.projectbrain/brain.db'))).toBe(true);
    expect(existsSync(join(root, 'packages/a/.projectbrain'))).toBe(false);
    for (const dir of [homedir(), process.platform === 'win32' ? 'C:\\' : '/']) {
      const r = await run(root, ['setup', dir], scriptedPrompter([]), { agentTools: fakeTools(['claude']) });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('is not a project folder');
    }
  });

  it('hands over the command only when Claude Code cannot be asked, and says why', async () => {
    const missing = await run(root, ['setup', '--yes'], undefined, { agentTools: fakeTools(['claude'], { missing: true }) });
    expect(missing.stdout).toContain('one step is left for you');
    expect(missing.stdout).toContain('claude mcp add --transport stdio --scope local projectbrain');
    expect(missing.stdout).not.toContain('Connected.');
    const fails = await run(root, ['setup', '--yes'], undefined, { agentTools: fakeTools(['claude'], { fails: true }) });
    expect(fails.code).toBe(1);
    expect(fails.stderr).toContain('no such option');
    expect(fails.stderr).toContain('claude mcp add');
  });

  it('agents doctor offers to fix what it finds, and uninstall takes the registration away', async () => {
    await run(root, ['init']);
    writeFileSync(claudeFile(), JSON.stringify({ projects: {} }));
    const io = { agentTools: fakeTools(['claude']) };
    const no = await run(root, ['agents', 'doctor'], scriptedPrompter(['n']), io);
    expect(no.stdout).toContain('WARN');
    expect(no.stdout).not.toContain('claude mcp add');
    expect(servers()).toEqual({});
    // An agent or a script is never asked and changes nothing.
    expect((await run(root, ['agents', 'doctor'], undefined, io)).stdout).toContain('claude mcp add');
    expect(servers()).toEqual({});

    expect((await run(root, ['agents', 'doctor'], scriptedPrompter(['']), io)).code).toBe(0);
    expect((await run(root, ['agents', 'doctor'], scriptedPrompter([]), io)).stdout).not.toContain('WARN');
    expect((await run(root, ['agents', 'uninstall', '--claude', '--yes'], undefined, io)).code).toBe(0);
    expect(Object.values(servers()).every((s) => s === undefined)).toBe(true);
  });
});

describe('finding Claude Code', () => {
  let dir: string;
  beforeEach(() => (dir = tempDir()));
  afterEach(() => removeDir(dir));

  it('never looks inside the repository or in relative folders', () => {
    const repo = join(dir, 'repo');
    const outside = join(dir, 'tools');
    const folders = programFolders(repo, [repo, join(repo, 'node_modules/.bin'), '.', 'bin', '', outside].join(delimiter));
    expect(folders).toContain(outside);
    expect(folders.filter((f) => f.startsWith(repo) || !/^([A-Za-z]:|\/)/.test(f))).toEqual([]);
    // Another way into the repository is still the repository.
    const link = join(dir, 'link');
    mkdirSync(join(repo, 'node_modules/.bin'), { recursive: true });
    symlinkSync(repo, link, 'junction');
    expect(programFolders(repo, [link, join(link, 'node_modules/.bin')].join(delimiter)).filter((f) => f.startsWith(link))).toEqual([]);
    expect(programFolders(link, join(repo, 'node_modules/.bin')).filter((f) => f.startsWith(repo))).toEqual([]);
    // So is a folder in it that links to somewhere else, or whose name starts with two dots.
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(repo, '..bin'));
    symlinkSync(outside, join(repo, 'tools'), 'junction');
    const inRepo = [join(repo, 'tools'), join(link, 'tools'), join(repo, '..bin')];
    expect(programFolders(repo, inRepo.join(delimiter)).filter((f) => inRepo.includes(f))).toEqual([]);
  });

  it('starts the program behind npm\'s command file directly, without a shell', () => {
    const pkg = join(dir, 'node_modules/@anthropic-ai/claude-code');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    writeFileSync(join(dir, 'claude.cmd'), '');
    expect(findClaude([dir], 'win32')).toBeNull();
    writeFileSync(join(pkg, 'cli.js'), '');
    chmodSync(join(pkg, 'cli.js'), 0o755);
    expect(findClaude([dir], 'win32')).toEqual([process.execPath, [join(pkg, 'cli.js')]]);
    writeFileSync(join(pkg, 'bin/claude.exe'), '');
    chmodSync(join(pkg, 'bin/claude.exe'), 0o755);
    expect(findClaude([dir], 'win32')).toEqual([join(pkg, 'bin/claude.exe'), []]);
  });

  it('passes folder names on unchanged, whatever characters they hold', () => {
    // A stand-in program that prints what it was given; `env` finds node on POSIX.
    const tools = join(dir, 'tools');
    const repo = join(dir, 'a & b $(x) 100%');
    mkdirSync(repo);
    const script = '#!/usr/bin/env node\nconsole.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) })); process.exit(1);\n';
    if (process.platform === 'win32') writeFiles(tools, { 'node_modules/@anthropic-ai/claude-code/cli.js': script });
    else {
      writeFiles(tools, { claude: script });
      chmodSync(join(tools, 'claude'), 0o755);
    }
    vi.stubEnv('PATH', [tools, process.env.PATH].join(delimiter));
    try {
      const r = agentTools.claude(repo)!.register(repo, '/opt/pb/bin.js', undefined);
      expect(r.ok).toBe(false);
      const seen = JSON.parse(r.output) as { cwd: string; args: string[] };
      expect(seen.cwd.endsWith('a & b $(x) 100%')).toBe(true);
      expect(seen.args.slice(0, 7)).toEqual(['mcp', 'add', '--transport', 'stdio', '--scope', 'local', 'projectbrain']);
      expect(seen.args).toContain(repo.replace(/\\/g, '/'));
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
