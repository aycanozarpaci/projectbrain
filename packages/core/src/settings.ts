import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PbError, msg } from '@projectbrain/shared';
import { z } from 'zod';
import { projectbrainHome, withFileLock } from './registry.js';

/**
 * Personal settings for this machine, in `~/.projectbrain/config.json`: the interface language,
 * the dashboard's theme and color, and whether it may ask npm for new versions. They hold no project data. English is the source language; agent-facing
 * text (MCP tool descriptions, the context for agents) always stays English.
 */

/** Languages of the dashboard. The terminal has English and Turkish and stays English in the others. */
export const LANGUAGES = ['en', 'tr', 'es', 'pt', 'de', 'fr', 'ru', 'zh', 'ja', 'ko'] as const;
export type Language = (typeof LANGUAGES)[number];
export const THEMES = ['auto', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
/** The color of the dashboard's dark plates; the first is the default. */
export const COLORS = ['pine', 'emerald', 'forest', 'petrol', 'midnight', 'plum', 'graphite'] as const;
export type Color = (typeof COLORS)[number];

/** Whether the dashboard may ask npm once a day for a newer version (updates.ts). Not set: it asks the person first. */
export const UPDATES = ['on', 'off'] as const;
export type Updates = (typeof UPDATES)[number];

export const SETTINGS_FILE = 'config.json';

const SettingsSchema = z
  .object({
    language: z.enum(LANGUAGES).optional(),
    theme: z.enum(THEMES).optional(),
    color: z.enum(COLORS).optional(),
    updates: z.enum(UPDATES).optional(),
  })
  .strict();
export type Settings = z.infer<typeof SettingsSchema>;
export const SETTING_KEYS = ['language', 'theme', 'color', 'updates'] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];
/** The values each setting takes. */
export const SETTING_VALUES: Record<SettingKey, readonly string[]> = { language: LANGUAGES, theme: THEMES, color: COLORS, updates: UPDATES };

const FileSchema = z.object({ format: z.literal('projectbrain-config'), version: z.literal(1), settings: SettingsSchema }).strict();

export const settingsPath = (home = projectbrainHome()): string => join(home, SETTINGS_FILE);

/** Reads the settings; a missing file means defaults, an invalid one is an error and is never overwritten. */
export function readSettings(home = projectbrainHome()): Settings {
  const file = settingsPath(home);
  if (!existsSync(file)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new PbError('VALIDATION', msg('{file} is not valid JSON ({reason}); fix or delete it. It was not changed.', { file, reason: err instanceof Error ? err.message : String(err) }));
  }
  const parsed = FileSchema.safeParse(raw);
  if (!parsed.success) throw new PbError('VALIDATION', msg('{file} is not a ProjectBrain settings file ({reason}); fix or delete it. It was not changed.', { file, reason: parsed.error.issues[0]?.message ?? 'invalid' }));
  return parsed.data.settings;
}

/** Like readSettings, but a broken file gives the defaults: for places that must not fail (the dashboard). */
export function readSettingsOrDefaults(home = projectbrainHome()): Settings {
  try {
    return readSettings(home);
  } catch {
    return {};
  }
}

/** Sets (value) or removes (null) one setting. The value is validated before anything is written. */
export function updateSetting(key: SettingKey, value: string | null, home = projectbrainHome()): Settings {
  if (!(SETTING_KEYS as readonly string[]).includes(key)) throw new PbError('VALIDATION', msg('unknown setting "{name}"; settings: {list}', { name: key, list: SETTING_KEYS.join(', ') }));
  const allowed = SETTING_VALUES[key];
  if (value !== null && !allowed.includes(value)) throw new PbError('VALIDATION', msg('{name} must be one of: {list}', { name: key, list: allowed.join(', ') }));
  const file = settingsPath(home);
  return withFileLock(file, () => {
    const next: Settings = { ...readSettings(home) };
    if (value === null) delete next[key];
    else (next as Record<string, string>)[key] = value;
    mkdirSync(home, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ format: 'projectbrain-config', version: 1, settings: next }, null, 2)}\n`);
    renameSync(tmp, file);
    return next;
  });
}

/** Picks a supported language from an HTTP Accept-Language header, or null. */
export function languageFromAcceptHeader(header: string | undefined): Language | null {
  if (!header) return null;
  const wanted = header
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((x) => x.trim()).find((x) => x.startsWith('q='));
      return { tag: tag.toLowerCase(), q: q ? Number(q.slice(2)) || 0 : 1 };
    })
    .filter((x) => x.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of wanted) {
    const base = tag.split('-')[0] ?? '';
    if ((LANGUAGES as readonly string[]).includes(base)) return base as Language;
  }
  return null;
}
