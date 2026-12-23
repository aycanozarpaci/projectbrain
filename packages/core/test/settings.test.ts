import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPbError } from '@projectbrain/shared';
import { languageFromAcceptHeader, readSettings, readSettingsOrDefaults, settingsPath, updateSetting } from '../src/settings.js';
import { removeDir, tempDir } from './helpers.js';

describe('personal settings', () => {
  let home: string;
  beforeEach(() => {
    home = tempDir();
  });
  afterEach(() => removeDir(home));

  it('starts empty, sets and unsets a value, and keeps the file versioned', () => {
    expect(readSettings(home)).toEqual({});
    expect(updateSetting('language', 'tr', home)).toEqual({ language: 'tr' });
    expect(updateSetting('theme', 'light', home)).toEqual({ language: 'tr', theme: 'light' });
    expect(JSON.parse(readFileSync(settingsPath(home), 'utf8'))).toEqual({ format: 'projectbrain-config', version: 1, settings: { language: 'tr', theme: 'light' } });
    expect(updateSetting('color', 'petrol', home)).toEqual({ language: 'tr', theme: 'light', color: 'petrol' });
    updateSetting('color', null, home);
    expect(updateSetting('language', null, home)).toEqual({ theme: 'light' });
    expect(readSettings(home)).toEqual({ theme: 'light' });
  });

  it('refuses unknown keys and values without writing anything', () => {
    for (const [k, v] of [['language', 'nl'], ['theme', 'neon'], ['color', 'neon'], ['updates', 'yes'], ['colour', 'red']] as const) {
      try {
        updateSetting(k as 'language', v, home);
        expect.unreachable();
      } catch (err) {
        expect(isPbError(err) && err.code).toBe('VALIDATION');
      }
    }
    expect(readSettings(home)).toEqual({});
  });

  it('never overwrites a broken file, and the dashboard falls back to defaults', () => {
    writeFileSync(settingsPath(home), '{ not json');
    expect(() => readSettings(home)).toThrow(/not valid JSON/);
    expect(() => updateSetting('language', 'tr', home)).toThrow(/not valid JSON/);
    expect(readFileSync(settingsPath(home), 'utf8')).toBe('{ not json');
    expect(readSettingsOrDefaults(home)).toEqual({});
    writeFileSync(settingsPath(home), JSON.stringify({ format: 'projectbrain-config', version: 1, settings: { language: 'xx' } }));
    expect(() => readSettings(home)).toThrow(/not a ProjectBrain settings file/);
  });

  it('picks a supported language from Accept-Language', () => {
    expect(languageFromAcceptHeader(undefined)).toBeNull();
    expect(languageFromAcceptHeader('tr-TR,tr;q=0.9,en-US;q=0.8')).toBe('tr');
    expect(languageFromAcceptHeader('nl-NL,en;q=0.5,tr;q=0.4')).toBe('en');
    expect(languageFromAcceptHeader('en;q=0.2, tr;q=0.9')).toBe('tr');
    expect(languageFromAcceptHeader('tr;q=0, nl')).toBeNull();
    expect(languageFromAcceptHeader('pt-PT, en;q=0.5')).toBe('pt');
    expect(languageFromAcceptHeader('zh-CN,zh;q=0.9')).toBe('zh');
  });
});
