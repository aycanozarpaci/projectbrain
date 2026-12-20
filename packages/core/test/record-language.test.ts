import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { tables } from '@projectbrain/db';
import { getBriefContext, getContext } from '../src/context-engine.js';
import type { ProjectContext } from '../src/context.js';
import { initProject } from '../src/project-service.js';
import { proposeMemory, proposeRule } from '../src/proposals.js';
import {
  getRecordLanguage,
  languageName,
  recordLanguageInstruction,
  rec,
  renderRecord,
  setRecordLanguage,
  useRecordCatalogs,
} from '../src/record-language.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

// A stand-in catalog: the real Turkish one lives in the CLI, which registers it at startup.
useRecordCatalogs({
  xx: {},
  tr: {
    'Mandatory rule {ref}: {text}': 'Zorunlu kural {ref}: {text}',
    'Fact {ref}: {summary}': 'Bilgi {ref}: {summary}',
    'TypeScript config present ({file})': 'TypeScript yapılandırması var ({file})',
  },
});

describe('record language', () => {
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

  const summaryOf = (key: string) =>
    ctx.db
      .select({ s: tables.memoryEntries.summary })
      .from(tables.memoryEntries)
      .where(and(eq(tables.memoryEntries.projectId, ctx.projectId), eq(tables.memoryEntries.factKey, key)))
      .get()?.s;

  it('is unset (English) by default, and agents get no language line', () => {
    expect(getRecordLanguage(ctx)).toBeNull();
    const c = getContext(ctx, {});
    expect(c.recordLanguage).toBeNull();
    expect(c.markdown).not.toContain('Write the rules');
    expect(getBriefContext(ctx)).not.toContain('Write the rules');
  });

  it('accepts known language codes in canonical form and refuses the rest', () => {
    expect(setRecordLanguage(ctx, 'TR', 'cli:user')).toEqual({ code: 'tr', name: 'Turkish' });
    expect(setRecordLanguage(ctx, 'pt-br', 'cli:user').code).toBe('pt-BR');
    expect(() => setRecordLanguage(ctx, 'klingon-please', 'cli:user')).toThrow(/language code/);
    expect(() => setRecordLanguage(ctx, 'qq', 'cli:user')).toThrow(/not a known language code/);
    expect(getRecordLanguage(ctx)).toBe('pt-BR');
    expect(setRecordLanguage(ctx, null, 'cli:user')).toEqual({ code: null, name: 'English' });
    expect(getRecordLanguage(ctx)).toBeNull();
  });

  it('journals a change once, and not a repeat of the same value', () => {
    const events = () =>
      ctx.db
        .select()
        .from(tables.events)
        .where(and(eq(tables.events.projectId, ctx.projectId), eq(tables.events.type, 'project.record_language_set')))
        .all().length;
    setRecordLanguage(ctx, 'tr', 'cli:user');
    setRecordLanguage(ctx, 'tr', 'cli:user');
    expect(events()).toBe(1);
  });

  it('tells agents to write in it: context, brief and the instruction line', () => {
    setRecordLanguage(ctx, 'tr', 'cli:user');
    const line = recordLanguageInstruction('tr')!;
    expect(line).toContain('in Turkish (tr)');
    const c = getContext(ctx, {});
    expect(c.recordLanguage).toBe('tr');
    expect(c.markdown.split('\n').slice(0, 4)).toContain(line);
    expect(getBriefContext(ctx)).toContain(line);
    expect(recordLanguageInstruction('en')).toBeNull();
    expect(recordLanguageInstruction('en-GB')).toBeNull();
  });

  it('writes approval summaries and discovery facts in it when a catalog exists', () => {
    setRecordLanguage(ctx, 'tr', 'cli:user');
    expect(proposeRule(ctx, { text: 'Testleri yaz.', severity: 'mandatory' }, 'agent:codex').approval.summary).toMatch(/^Zorunlu kural R-\d+: Testleri yaz\.$/);
    expect(proposeMemory(ctx, { kind: 'fact', summary: 'Port 7999.' }, 'agent:codex').approval.summary).toMatch(/^Bilgi M-\d+: Port 7999\.$/);

    // Discovery facts keep their English summary until init runs again, then change in place.
    expect(summaryOf('node.tsconfig@tsconfig.json')).toBe('TypeScript config present (tsconfig.json)');
    initProject(root).ctx.close();
    expect(summaryOf('node.tsconfig@tsconfig.json')).toBe('TypeScript yapılandırması var (tsconfig.json)');
    // A template the catalog lacks stays English.
    expect(summaryOf('node.lockfile@pnpm-lock.yaml')).toBe('pnpm lockfile present (pnpm-lock.yaml)');

    // Languages without a catalog get English records; agents are still told the language.
    setRecordLanguage(ctx, 'de', 'cli:user');
    expect(proposeRule(ctx, { text: 'Tests schreiben.', severity: 'advisory' }, 'agent:codex').approval.summary).toMatch(/^Advisory rule R-\d+: /);
    expect(getContext(ctx, {}).markdown).toContain('in German (de)');
  });

  it('renders templates, falling back from a region to its language', () => {
    const t = rec('Mandatory rule {ref}: {text}', { ref: 'R-1', text: 'x' });
    expect(renderRecord(null, t)).toBe('Mandatory rule R-1: x');
    expect(renderRecord('tr-TR', t)).toBe('Zorunlu kural R-1: x');
    expect(renderRecord('xx', t)).toBe('Mandatory rule R-1: x');
    expect(languageName('ja')).toBe('Japanese');
  });
});
