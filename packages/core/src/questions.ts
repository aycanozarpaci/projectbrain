import { and, asc, eq } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction, type Executor } from '@projectbrain/db';
import {
  ActorSchema,
  AddQuestionInput,
  AnswerQuestionInput,
  ExpectedVersion,
  formatRef,
  parseInput,
  PbError,
  type QuestionView, msg } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { nowIso } from './util.js';
import { updateVersioned } from './versioning.js';
import { questionView, type QuestionRow } from './views.js';

function getQuestionRow(tx: Executor, projectId: number, id: number): QuestionRow {
  const row = tx.select().from(tables.questions).where(eq(tables.questions.id, id)).get();
  if (row === undefined || row.projectId !== projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('question', id) }));
  return row;
}

export function getQuestion(ctx: ProjectContext, id: number): QuestionView {
  return questionView(getQuestionRow(ctx.db, ctx.projectId, id));
}

export function listQuestions(ctx: ProjectContext, opts: { includeClosed?: boolean } = {}): QuestionView[] {
  const q = tables.questions;
  const where = opts.includeClosed ? eq(q.projectId, ctx.projectId) : and(eq(q.projectId, ctx.projectId), eq(q.status, 'open'));
  return ctx.db.select().from(q).where(where).orderBy(asc(q.id)).all().map(questionView);
}

export function addQuestion(ctx: ProjectContext, input: unknown, actorInput: string): QuestionView {
  const data = parseInput(AddQuestionInput, input);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    if (data.taskId !== undefined) {
      const task = tx.select({ projectId: tables.tasks.projectId }).from(tables.tasks).where(eq(tables.tasks.id, data.taskId)).get();
      if (task === undefined || task.projectId !== ctx.projectId) throw new PbError('NOT_FOUND', msg('{ref} does not exist', { ref: formatRef('task', data.taskId) }));
    }
    const row = tx
      .insert(tables.questions)
      .values({
        projectId: ctx.projectId,
        text: data.text,
        status: 'open',
        blocking: data.blocking,
        taskId: data.taskId ?? null,
        createdBy: actor,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    appendEvent(tx, ctx.projectId, { type: 'question.opened', actor, payload: { ref: formatRef('question', row.id), blocking: row.blocking } }, now);
    return questionView(row);
  });
}

export function answerQuestion(ctx: ProjectContext, id: number, input: unknown, expectedVersionInput: number, actorInput: string): QuestionView {
  const data = parseInput(AnswerQuestionInput, input);
  const expectedVersion = parseInput(ExpectedVersion, expectedVersionInput);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const row = getQuestionRow(tx, ctx.projectId, id);
    if (row.status === 'closed') throw new PbError('INVALID_STATE', msg('{ref} is closed', { ref: formatRef('question', id) }));
    if (row.status === 'answered' && actor.startsWith('agent:') && !row.answeredBy?.startsWith('agent:')) {
      throw new PbError('INVALID_STATE', msg('{ref} was answered by a person; only a person can change that answer', { ref: formatRef('question', id) }));
    }
    updateVersioned(tx, tables.questions, 'question', id, expectedVersion, {
      status: 'answered',
      answer: data.answer,
      answeredBy: actor,
      updatedAt: now,
    });
    // A replaced answer stays readable in the journal.
    const previous = row.status === 'answered' ? { previous: { answer: row.answer, by: row.answeredBy } } : {};
    appendEvent(tx, ctx.projectId, { type: 'question.answered', actor, payload: { ref: formatRef('question', id), ...previous } }, now);
    return questionView(getQuestionRow(tx, ctx.projectId, id));
  });
}

export function closeQuestion(ctx: ProjectContext, id: number, expectedVersionInput: number, actorInput: string): QuestionView {
  const expectedVersion = parseInput(ExpectedVersion, expectedVersionInput);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  return writeTransaction(ctx.db, (tx) => {
    const row = getQuestionRow(tx, ctx.projectId, id);
    if (row.status === 'closed') throw new PbError('INVALID_STATE', msg('{ref} is already closed', { ref: formatRef('question', id) }));
    updateVersioned(tx, tables.questions, 'question', id, expectedVersion, { status: 'closed', updatedAt: now });
    appendEvent(tx, ctx.projectId, { type: 'question.closed', actor, payload: { ref: formatRef('question', id) } }, now);
    return questionView(getQuestionRow(tx, ctx.projectId, id));
  });
}
