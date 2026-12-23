import type { Command } from 'commander';
import { COLORS, LANGUAGES, readSettings, SETTING_KEYS, SETTING_VALUES, settingsPath, THEMES, UPDATES, updateSetting, type SettingKey, type Settings } from '@projectbrain/core';
import { PbError } from '@projectbrain/shared';
import { emit } from '../common.js';
import { tx } from '../i18n.js';
import type { Io } from '../io.js';

const defaults = (): Record<SettingKey, string> => ({ language: tx('en (or the browser language in the dashboard)'), theme: 'auto', color: COLORS[0], updates: tx('the dashboard asks you first') });

function key(value: string): SettingKey {
  if ((SETTING_KEYS as readonly string[]).includes(value)) return value as SettingKey;
  throw new PbError('VALIDATION', tx('unknown setting "{name}"; settings: {list}', { name: value, list: SETTING_KEYS.join(', ') }));
}

function format(settings: Settings): string {
  const d = defaults();
  const lines = SETTING_KEYS.map(
    (k) => `${k.padEnd(9)} ${settings[k] ?? `(${tx('not set: {default}', { default: d[k] })})`}    ${tx('one of: {list}', { list: SETTING_VALUES[k].join(', ') })}`,
  );
  return `${lines.join('\n')}\n\n${tx('File: {file}', { file: settingsPath() })}\n`;
}

export function registerConfigCommands(program: Command, io: Io): void {
  const config = program.command('config').description('personal settings on this machine: interface language, dashboard theme and color, notice of new versions');

  config
    .command('get', { isDefault: true })
    .description('show the settings')
    .argument('[key]', `one setting (${SETTING_KEYS.join(', ')})`)
    .option('--json', 'print machine-readable JSON')
    .action((name: string | undefined, opts: { json?: boolean }) => {
      const settings = readSettings();
      if (name === undefined) return emit(io, opts.json, settings, format);
      const k = key(name);
      return emit(io, opts.json, { [k]: settings[k] ?? null }, () => `${settings[k] ?? ''}\n`);
    });

  config
    .command('set')
    .description(`change a setting, e.g. "config set language tr" (languages: ${LANGUAGES.join(', ')}; themes: ${THEMES.join(', ')}; colors: ${COLORS.join(', ')}; updates: ${UPDATES.join(', ')})`)
    .argument('<key>', SETTING_KEYS.join(' | '))
    .argument('<value>', 'the new value')
    .option('--json', 'print machine-readable JSON')
    .action((name: string, value: string, opts: { json?: boolean }) => {
      const settings = updateSetting(key(name), value);
      emit(io, opts.json, settings, (s) => `${name} = ${value}\n${name === 'language' ? `${tx('The dashboard uses it, and so does the terminal when it is en or tr; a browser may still choose another language for the dashboard. Output for programs (--json) and for agents stays English.')}\n` : ''}\n${format(s)}`);
    });

  config
    .command('unset')
    .description('go back to the default for a setting')
    .argument('<key>', SETTING_KEYS.join(' | '))
    .option('--json', 'print machine-readable JSON')
    .action((name: string, opts: { json?: boolean }) => {
      const settings = updateSetting(key(name), null);
      emit(io, opts.json, settings, format);
    });
}
