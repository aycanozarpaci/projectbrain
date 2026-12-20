import { describe, expect, it } from 'vitest';
import { checkClaudeRegistration } from '../src/claude-registration.js';

const server = (root: string) => ({ projectbrain: { type: 'stdio', command: 'node', args: ['bin.js', 'mcp', '--root', root, '--agent', 'claude-code'] } });
const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
const repo = process.platform === 'win32' ? 'D:/work/app' : '/work/app';
const otherCase = process.platform === 'win32' ? 'd:/work/app' : '/WORK/app';

describe('checkClaudeRegistration', () => {
  it('is fine when the server is registered for the path', () => {
    const r = checkClaudeRegistration({ projects: { [repo]: { mcpServers: server(repo) } } }, repo);
    expect(r.findings.map((f) => f.level)).toEqual(['ok']);
    expect(r.entries).toEqual([{ path: repo, registered: true, serverRoot: repo, serverBin: 'bin.js' }]);
  });

  it.runIf(caseInsensitive)('warns about a spelling of the path that has no server', () => {
    const config = { projects: { [repo]: { mcpServers: server(repo) }, [otherCase]: { mcpServers: {} }, '/elsewhere': { mcpServers: server('/elsewhere') } } };
    const r = checkClaudeRegistration(config, repo);
    expect(r.entries.map((e) => e.path).sort()).toEqual([repo, otherCase].sort());
    const warn = r.findings.find((f) => f.level === 'warn');
    expect(warn?.registerFrom).toBe(otherCase);
    expect(warn?.message).toContain('get no ProjectBrain tools');
  });

  it('warns when nothing is registered, about user scope, and about a server for another folder', () => {
    expect(checkClaudeRegistration({}, repo).findings).toEqual([expect.objectContaining({ level: 'warn', registerFrom: repo })]);
    expect(checkClaudeRegistration(null, repo).findings[0]?.level).toBe('warn');
    const user = checkClaudeRegistration({ mcpServers: server(repo) }, repo);
    expect(user.userScope).toBe(true);
    expect(user.findings.map((f) => f.message).join()).toContain('user scope');
    const wrong = checkClaudeRegistration({ projects: { [repo]: { mcpServers: server('/somewhere/else') } } }, repo);
    expect(wrong.findings[0]).toEqual(expect.objectContaining({ level: 'warn', registerFrom: repo }));
  });

  it('ignores malformed entries instead of failing', () => {
    const r = checkClaudeRegistration({ projects: { [repo]: 'x', [`${repo}/sub`]: { mcpServers: server(repo) } }, mcpServers: [] }, repo);
    expect(r.entries).toEqual([{ path: repo, registered: false, serverRoot: null, serverBin: null }]);
  });

  it('warns when the registered server runs another ProjectBrain copy than this CLI', () => {
    const config = { projects: { [repo]: { mcpServers: server(repo) } } };
    expect(checkClaudeRegistration(config, repo, 'bin.js').findings.map((f) => f.level)).toEqual(['ok']);
    const other = checkClaudeRegistration(config, repo, '/usr/lib/node_modules/projectbrain/dist/bin.js').findings;
    expect(other).toEqual([expect.objectContaining({ level: 'warn', registerFrom: repo, replace: true })]);
    expect(other[0]!.message).toContain('runs another ProjectBrain copy (bin.js)');
  });
});
