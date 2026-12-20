import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { appendEvent, tables, writeTransaction, type Executor } from '@projectbrain/db';
import { ActorSchema, msg, parseInput, PbError } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { nowIso } from './util.js';

/**
 * The record language of a project: the language its rules, decisions, questions, memory and
 * handoff notes are written in. Agents are told to write in it; the records ProjectBrain writes
 * itself (discovery facts, approval summaries) use it when a catalog exists for it. Unset means
 * English. The repository, tool descriptions and fixed texts stay English whatever it is.
 */

/** A record template and its values; English text comes from filling the template. */
export interface RecordText {
  readonly template: string;
  readonly params: Readonly<Record<string, string | number>>;
}

/** A record template. The first argument must be a string literal: a test checks every catalog has it. */
export function rec(template: string, params: Readonly<Record<string, string | number>> = {}): RecordText {
  return { template, params };
}

export type RecordCatalog = Readonly<Record<string, string>>;

const catalogs = new Map<string, RecordCatalog>();

/**
 * Registers the translations of record templates, keyed by language. The CLI, which starts the
 * MCP server and the dashboard too, calls this once; core itself holds English only.
 */
export function useRecordCatalogs(list: Readonly<Record<string, RecordCatalog>>): void {
  for (const [lang, catalog] of Object.entries(list)) catalogs.set(lang, catalog);
}

function catalogFor(language: string | null): RecordCatalog | undefined {
  if (language === null) return undefined;
  return catalogs.get(language) ?? catalogs.get(language.split('-')[0]!);
}

/** The text in the record language, or English when there is no translation. */
export function renderRecord(language: string | null, text: RecordText): string {
  return msg(catalogFor(language)?.[text.template] ?? text.template, text.params);
}

const names = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });

/** English name of a language code, e.g. "Turkish" for tr. */
export function languageName(code: string): string {
  return names.of(code) ?? code;
}

/** A BCP 47 language tag that Intl knows, such as tr, de or pt-BR; returned in canonical form. */
export const RecordLanguageSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/, 'expected a language code such as tr, de or pt-BR')
  .transform((s, c) => {
    try {
      const code = Intl.getCanonicalLocales(s)[0]!;
      if (names.of(code) !== undefined) return code;
    } catch {
      // reported below
    }
    c.addIssue({ code: 'custom', message: `"${s}" is not a known language code` });
    return z.NEVER;
  });

export function recordLanguageOf(db: Executor, projectId: number): string | null {
  const row = db.select({ language: tables.projects.recordLanguage }).from(tables.projects).where(eq(tables.projects.id, projectId)).get();
  return row?.language ?? null;
}

export function getRecordLanguage(ctx: ProjectContext): string | null {
  return recordLanguageOf(ctx.db, ctx.projectId);
}

export interface RecordLanguageView {
  /** null means unset: records are written in English. */
  code: string | null;
  name: string;
}

export function recordLanguageView(code: string | null): RecordLanguageView {
  return { code, name: code === null ? 'English' : languageName(code) };
}

/**
 * Sets the record language, or clears it with null. A person does this from the terminal; there
 * is no MCP tool for it. Records already written keep their language.
 */
export function setRecordLanguage(ctx: ProjectContext, input: string | null, actorInput: string): RecordLanguageView {
  const code = input === null ? null : parseInput(RecordLanguageSchema, input);
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  writeTransaction(ctx.db, (tx) => {
    const project = tx.select().from(tables.projects).where(eq(tables.projects.id, ctx.projectId)).get();
    if (project === undefined) throw new PbError('NOT_FOUND', msg('project {id} does not exist', { id: ctx.projectId }));
    if (project.recordLanguage === code) return;
    tx.update(tables.projects).set({ recordLanguage: code }).where(eq(tables.projects.id, ctx.projectId)).run();
    appendEvent(tx, ctx.projectId, { type: 'project.record_language_set', actor, payload: { language: code } }, now);
  });
  return recordLanguageView(code);
}

/** The line agents get: in which language to write what they propose. Null for English. */
export function recordLanguageInstruction(code: string | null): string | null {
  if (code === null || code === 'en' || code.startsWith('en-')) return null;
  return `Write the rules, decisions, questions, memory entries, task titles and handoff notes you propose for this project in ${languageName(code)} (${code}); keep code, file names and commands as they are.`;
}
