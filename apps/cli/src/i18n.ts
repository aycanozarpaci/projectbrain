import type { Language } from '@projectbrain/core';
import { TR, TR_CORE, TR_RECORDS } from './i18n-tr.js';

/**
 * Terminal output for people follows the `language` setting (T-11). English is the source: a
 * message is written in English where it is used, as `tx('Removed {name}.', { name })`, and the
 * other languages map that English text to theirs. A test checks that every message and every
 * help text has a translation with the same placeholders.
 *
 * Core writes its errors and check messages in English with `msg('{ref} does not exist', { ref })`
 * (see @projectbrain/shared). `translateText` finds such a text's template again and translates it.
 *
 * Output for programs and agents never goes through here: `--json` runs in English, and the agent
 * hook, the context and the MCP server get core's English text as it is.
 */

/** Only some languages of the dashboard have a terminal catalog; the terminal is English in the others. */
type Catalogs = Readonly<Partial<Record<Language, Readonly<Record<string, string>>>>>;

/** The terminal's own messages (tx) and help texts. */
export const CLI_CATALOGS: Catalogs = { tr: TR };
/** Core's message templates (msg in @projectbrain/shared), used only by translateText. */
export const CORE_CATALOGS: Catalogs = { tr: TR_CORE };
/**
 * Records core writes itself (discovery facts, approval summaries, rec() in core), in a project's
 * record language. They are stored that way, unlike the terminal's own text, which is translated
 * when shown.
 */
export const RECORD_CATALOGS: Catalogs = { tr: TR_RECORDS };

let current: Language = 'en';

export function useCliLanguage(language: Language): void {
  current = language in CLI_CATALOGS ? language : 'en';
}

export const cliLanguage = (): Language => current;

/** Translates text known only at run time, such as help descriptions. */
export function translate(source: string): string {
  return current === 'en' ? source : (CLI_CATALOGS[current]?.[source] ?? source);
}

/** Placeholders whose value is itself a list of core messages joined with "; " (gate conditions). */
const NESTED = new Set(['unmet']);

interface Pattern {
  regex: RegExp;
  keys: string[];
  target: string;
  literal: number;
}

const patterns = new Map<Language, Pattern[]>();

/** Every core template with placeholders as a pattern, the most specific (longest literal text) first. */
function patternsFor(language: Language): Pattern[] {
  const cached = patterns.get(language);
  if (cached) return cached;
  const list: Pattern[] = [];
  for (const [source, target] of Object.entries(CORE_CATALOGS[language] ?? {})) {
    const keys = [...source.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    if (keys.length === 0 || new Set(keys).size !== keys.length) continue;
    const parts = source.split(/\{\w+\}/);
    const body = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]*?)');
    list.push({ regex: new RegExp(`^${body}$`), keys, target, literal: parts.join('').length });
  }
  list.sort((a, b) => b.literal - a.literal);
  patterns.set(language, list);
  return list;
}

/**
 * Translates an English text that core built with msg(), by finding its template; text that is
 * not a known message (such as what people and agents wrote) comes back unchanged.
 */
export function translateText(text: string): string {
  if (current === 'en') return text;
  const exact = CORE_CATALOGS[current]?.[text];
  if (exact !== undefined) return exact;
  for (const p of patternsFor(current)) {
    const m = p.regex.exec(text);
    if (m === null) continue;
    const values = new Map(p.keys.map((k, i) => [k, m[i + 1] ?? '']));
    return p.target.replace(/\{(\w+)\}/g, (whole, key: string) => {
      const v = values.get(key);
      if (v === undefined) return whole;
      return NESTED.has(key) ? v.split('; ').map(translateText).join('; ') : v;
    });
  }
  return text;
}

/** Translates a message and fills its {placeholders}. The first argument must be a string literal. */
export function tx(source: string, vars: Readonly<Record<string, string | number>> = {}): string {
  return translate(source).replace(/\{(\w+)\}/g, (whole, key: string) => (key in vars ? String(vars[key]) : whole));
}
