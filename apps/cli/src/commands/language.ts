import type { Command } from 'commander';
import { getRecordLanguage, recordLanguageView, setRecordLanguage, type RecordLanguageView } from '@projectbrain/core';
import { emit } from '../common.js';
import { cliLanguage, tx } from '../i18n.js';
import type { Io } from '../io.js';
import { withCommon, withProject, type CommonOptions } from './shared-options.js';

/** The language name in the terminal's language, e.g. "Türkçe" for tr in Turkish. */
const nameOf = (code: string): string => new Intl.DisplayNames([cliLanguage()], { type: 'language' }).of(code) ?? code;

function format(view: RecordLanguageView, changed: boolean): string {
  const name = view.code === null ? '' : nameOf(view.code);
  const lines = [
    view.code === null
      ? tx('Record language: English (not set)')
      : tx('Record language: {name} ({code})', { name, code: view.code }),
  ];
  if (changed) {
    lines.push(
      view.code === null
        ? tx('Agents write new records in English again.')
        : tx('Agents are told to write new rules, decisions, questions, memory and handoff notes in {name}.', { name }),
      tx('Records written before keep their language. Run "projectbrain init" to rewrite the facts ProjectBrain found itself.'),
    );
  } else {
    lines.push(tx('Change it with "projectbrain language <code>", e.g. tr, de or pt-BR; go back to English with --clear.'));
  }
  return `${lines.join('\n')}\n`;
}

export function registerLanguageCommand(program: Command, io: Io): void {
  withCommon(
    program
      .command('language')
      .description('the language this project records are written in (rules, decisions, questions, memory, notes)')
      .argument('[code]', 'a language code such as tr, de or pt-BR')
      .option('--clear', 'go back to English'),
  ).action((code: string | undefined, opts: CommonOptions & { clear?: boolean }) =>
    withProject(io, (ctx) => {
      if (code === undefined && !opts.clear) {
        return emit(io, opts.json, recordLanguageView(getRecordLanguage(ctx)), (v) => format(v, false));
      }
      const view = setRecordLanguage(ctx, opts.clear ? null : (code ?? null), opts.as);
      return emit(io, opts.json, view, (v) => format(v, true));
    }),
  );
}
