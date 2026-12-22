import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answerReaders, ANSWER_DAYS, recentAnswers, takeAnswers } from '../src/answers.js';
import type { ProjectContext } from '../src/context.js';
import { getContext } from '../src/context-engine.js';
import { getStatus, initProject } from '../src/project-service.js';
import { addQuestion, answerQuestion, getQuestion } from '../src/questions.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

describe('answers on their way to the agents', () => {
  let root: string;
  let ctx: ProjectContext;
  const ask = (text: string) => addQuestion(ctx, { text }, 'agent:codex');
  const answer = (id: number, text: string, by = 'ui:user') => answerQuestion(ctx, id, { answer: text }, getQuestion(ctx, id).version, by);
  const refs = (actor: string) => takeAnswers(ctx, actor).map((q) => q.ref);
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    ctx = initProject(root).ctx;
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });

  it('reach every agent once, and the journal says who read them', () => {
    ask('Which bank?');
    expect(refs('agent:codex')).toEqual([]);
    answer(1, 'Bank A');
    expect(answerReaders(ctx, 1)).toEqual([]);
    expect(takeAnswers(ctx, 'agent:codex')).toMatchObject([{ ref: 'Q-1', answer: 'Bank A' }]);
    expect(refs('agent:codex')).toEqual([]);
    expect(refs('agent:claude-code')).toEqual(['Q-1']);
    expect(answerReaders(ctx, 1).map((r) => r.actor)).toEqual(['agent:codex', 'agent:claude-code']);
    expect(getStatus(ctx).journal.ok).toBe(true);
  });

  it('come again after the person changed them', async () => {
    ask('Which bank?');
    answer(1, 'Bank A');
    expect(refs('agent:codex')).toEqual(['Q-1']);
    await new Promise((done) => setTimeout(done, 5));
    answer(1, 'Bank B');
    expect(answerReaders(ctx, 1)).toEqual([]);
    expect(takeAnswers(ctx, 'agent:codex')).toMatchObject([{ answer: 'Bank B' }]);
  });

  it('are only those a person gave, and not the old ones', () => {
    ask('Which bank?');
    ask('Which currency?');
    answer(1, 'Bank A', 'agent:codex');
    answer(2, 'EUR', 'cli:user');
    expect(refs('agent:claude-code')).toEqual(['Q-2']);
    expect(recentAnswers(ctx, Date.now() + (ANSWER_DAYS + 1) * 86_400_000)).toEqual([]);
  });

  it('stand in the context of a session that did not see them arrive', () => {
    ask('Which bank?');
    answer(1, 'Bank A');
    const { sections } = getContext(ctx, {});
    expect(sections.find((s) => s.name === 'questions')!.items[0]!.text).toBe('**Q-1** answered by the person: Which bank? Answer: Bank A');
  });
});
