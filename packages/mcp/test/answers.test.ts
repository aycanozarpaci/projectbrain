import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { answerQuestion, answerReaders, getQuestion, initProject, openProject } from '@projectbrain/core';
import { makeTsApp, removeDir, tempDir } from '../../core/test/helpers.js';
import { createServer, WAIT_MAX_SECONDS } from '../src/server.js';

describe('answers of the person, over MCP', () => {
  let root: string;
  let client: Client;
  let close: () => Promise<void>;

  type Result = { isError?: boolean; structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Result;
  const said = (r: Result) => r.content.map((c) => c.text ?? '').filter((t) => t.startsWith('The person answered'));
  /** What the dashboard does when the person sends the form. */
  const answer = (text: string) => {
    const ctx = openProject(root);
    try {
      answerQuestion(ctx, 1, { answer: text }, getQuestion(ctx, 1).version, 'ui:user');
    } finally {
      ctx.close();
    }
  };

  beforeEach(async () => {
    root = tempDir();
    makeTsApp(root);
    initProject(root).ctx.close();
    const server = createServer({ root });
    const [a, b] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'claude-code', version: '1.0.0' });
    await Promise.all([server.connect(b), client.connect(a)]);
    close = async () => {
      await client.close();
      await server.close();
    };
    await call('pb_question', { action: 'open', text: 'Which bank?', blocking: true });
  });
  afterEach(async () => {
    await close();
    removeDir(root);
  });

  it('come with the next call of any tool, once', async () => {
    expect(said(await call('pb_get_status'))).toEqual([]);
    answer('Bank A');
    expect(said(await call('pb_get_status'))).toEqual(['The person answered Q-1.\nQuestion: Which bank?\nAnswer: Bank A']);
    expect(said(await call('pb_get_status'))).toEqual([]);
  });

  it('end a wait as soon as they are there, and are not told twice', async () => {
    const waiting = call('pb_question', { action: 'wait', question_id: 'Q-1', wait_seconds: 20 });
    setTimeout(() => answer('Bank A'), 150);
    const started = Date.now();
    const r = await waiting;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.structuredContent).toMatchObject({ answered: true, question: { ref: 'Q-1', answer: 'Bank A' } });
    expect(said(r)).toEqual([]);
    expect(said(await call('pb_get_status'))).toEqual([]);
    const ctx = openProject(root);
    try {
      expect(answerReaders(ctx, 1).map((x) => x.actor)).toEqual(['agent:claude-code']);
    } finally {
      ctx.close();
    }
  });

  it('may not have come when a wait is over; the wait has a limit', async () => {
    expect((await call('pb_question', { action: 'wait', question_id: 'Q-1', wait_seconds: 1 })).structuredContent).toMatchObject({ answered: false, question: { status: 'open' } });
    expect((await call('pb_question', { action: 'wait', question_id: 'Q-1', wait_seconds: WAIT_MAX_SECONDS + 1 })).isError).toBe(true);
  });
});
