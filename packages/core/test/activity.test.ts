import { afterEach, describe, expect, it } from 'vitest';
import { addHandoff, addTask, agentActivity, getContext, initProject, listEvents, recordContextDelivery, recordSession, type ProjectContext } from '../src/index.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

describe('agent activity', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach(removeDir));
  const project = (): ProjectContext => {
    const root = tempDir();
    dirs.push(root);
    makeTsApp(root);
    return initProject(root).ctx;
  };

  it('is empty until an agent connects or acts, and never lists people', () => {
    const ctx = project();
    try {
      addTask(ctx, { title: 'Done by a person' }, 'cli:user');
      expect(agentActivity(ctx)).toEqual([]);
    } finally {
      ctx.close();
    }
  });

  it('lists each agent with its sessions, latest action, contexts and savings, most recent first', async () => {
    const ctx = project();
    try {
      recordSession(ctx, 'agent:codex', 'codex-mcp-client@0.9.0');
      addTask(ctx, { title: 'Add login' }, 'agent:codex');
      await new Promise((r) => setTimeout(r, 5));
      recordSession(ctx, 'agent:claude-code', 'claude-code@2.1.0');
      recordSession(ctx, 'agent:claude-code', 'claude-code@2.1.1');
      addHandoff(ctx, { text: 'Stopped halfway' }, 'agent:claude-code');
      await new Promise((r) => setTimeout(r, 5));
      const result = getContext(ctx, {});
      recordContextDelivery(ctx, 'agent:claude-code', result);

      const before = listEvents(ctx, { limit: 1000 });
      const list = agentActivity(ctx);
      expect(listEvents(ctx, { limit: 1000 })).toEqual(before);

      expect(list.map((a) => a.actor)).toEqual(['agent:claude-code', 'agent:codex']);
      expect(list[0]).toMatchObject({ client: 'claude-code@2.1.1', sessions: 2, contexts: 1, savedTokens: result.savings.savedTokens, lastAction: 'context.delivered' });
      expect(list[1]).toMatchObject({ client: 'codex-mcp-client@0.9.0', sessions: 1, contexts: 0, savedTokens: 0, lastAction: 'task.created' });
      expect(list[1]!.firstSeenAt <= list[1]!.lastActiveAt).toBe(true);
    } finally {
      ctx.close();
    }
  });
});
