import { Command, CommanderError, Help, type Argument, type Option } from 'commander';
import { resolveProjectRef, useRecordCatalogs } from '@projectbrain/core';
import { isPbError } from '@projectbrain/shared';
import { sentence } from './agent-text.js';
import { EXIT, exitCodeFor, windowWidth } from './common.js';
import { registerAgentCommands } from './commands/agents.js';
import { registerConfigCommands } from './commands/config.js';
import { registerContextCommands } from './commands/context.js';
import { registerDiscoveryCommands } from './commands/discovery.js';
import { registerExecutionCommands } from './commands/execution.js';
import { registerImportCommands } from './commands/imports.js';
import { registerLanguageCommand } from './commands/language.js';
import { registerLinkCommands } from './commands/links.js';
import { registerProjectCommands } from './commands/projects.js';
import { registerSetupCommand } from './commands/setup.js';
import { registerUiCommand } from './commands/ui.js';
import { registerReviewCommands } from './commands/review.js';
import { registerWorkCommands } from './commands/work.js';
import { cliLanguage, RECORD_CATALOGS, translate, translateText, tx, useCliLanguage } from './i18n.js';
import type { Io } from './io.js';
import { shown } from './safe-text.js';

// The CLI also starts the MCP server and the dashboard, so this covers every writer of records.
useRecordCatalogs(RECORD_CATALOGS);

/** Resolves when the person stops the process (Ctrl+C); long-running commands wait on it. */
const untilSignal = (): Promise<void> =>
  new Promise((resolve) => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  });

/** Help headings Commander prints; translated through styleTitle. */
const helpTitle = (title: string): string =>
  ({ 'Usage:': tx('Usage:'), 'Options:': tx('Options:'), 'Commands:': tx('Commands:'), 'Arguments:': tx('Arguments:') })[title] ?? title;

/** Commander's own description of an option or argument, with the text and its "(default: …)" translated. */
function translatedDescription(full: string, description: string): string {
  const text = description === '' ? full : full.replace(description, translate(description));
  return text.replace(/\(default: /, `(${tx('default:')} `).replace(/\(choices: /, `(${tx('choices:')} `);
}

/** Commander's error messages for a mistyped command line, in the person's language. */
export function commanderError(message: string): string {
  if (cliLanguage() === 'en') return message;
  const rules: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
    [/^error: unknown option '(.+?)'/, (m) => tx('error: unknown option {option}', { option: `'${m[1]}'` })],
    [/^error: unknown command '(.+?)'/, (m) => tx('error: unknown command {command}', { command: `'${m[1]}'` })],
    [/^error: missing required argument '(.+?)'/, (m) => tx('error: missing required argument {argument}', { argument: `'${m[1]}'` })],
    [/^error: option '(.+?)' argument missing/, (m) => tx('error: option {option} needs a value', { option: `'${m[1]}'` })],
    [/^error: required option '(.+?)' not specified/, (m) => tx('error: required option {option} is missing', { option: `'${m[1]}'` })],
    [/^error: option '(.+?)' argument '(.*?)' is invalid\./, (m) => tx('error: {value} is not valid for option {option}.', { option: `'${m[1]}'`, value: `'${m[2]}'` })],
    [/^error: too many arguments/, () => tx('error: too many arguments')],
  ];
  for (const [pattern, render] of rules) {
    const m = pattern.exec(message);
    if (m === null) continue;
    let rest = message.slice(m[0].length);
    // Keep what Commander adds after the sentence: a suggestion or the reason a value is invalid.
    rest = rest
      .replace(/\(Did you mean one of (.+)\?\)/, (_, list: string) => `(${tx('Did you mean one of {list}?', { list })})`)
      .replace(/\(Did you mean (.+)\?\)/, (_, one: string) => `(${tx('Did you mean {option}?', { option: one })})`)
      .replace(/expected an integer between (\d+) and (\d+)/, (_, min: string, max: string) => tx('expected an integer between {min} and {max}', { min, max }));
    if (pattern.source.includes('too many')) rest = rest.replace(/^[^\n]*/, '');
    return `${render(m)}${rest}`;
  }
  return message;
}

export function buildProgram(io: Io, setExitCode: (code: number) => void = () => {}, waitForStop: () => Promise<void> = untilSignal): Command {
  const program = new Command();
  program
    .name('projectbrain')
    .description('Local-first project memory and coordination for AI coding agents')
    .version('1.1.3')
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({ writeOut: (s) => io.out(s), writeErr: (s) => io.err(s), outputError: (s, write) => write(commanderError(s)) })
    .configureHelp({
      styleTitle: helpTitle,
      commandDescription: (cmd: Command) => translate(cmd.description()),
      subcommandDescription: (cmd: Command) => translate(cmd.summary() || cmd.description()),
      optionDescription(this: Help, option: Option) {
        return translatedDescription(Help.prototype.optionDescription.call(this, option), option.description ?? '');
      },
      argumentDescription(this: Help, argument: Argument) {
        return translatedDescription(Help.prototype.argumentDescription.call(this, argument), argument.description);
      },
    })
    .option('-p, --project <project>', 'run against a registered project (name, uid or path) instead of the current directory')
    .hook('preAction', () => {
      const ref = program.opts<{ project?: string }>().project;
      if (ref !== undefined) io.cwd = resolveProjectRef(ref, io.cwd).root;
    });
  registerSetupCommand(program, io, waitForStop, setExitCode);
  registerDiscoveryCommands(program, io);
  registerWorkCommands(program, io);
  registerReviewCommands(program, io);
  registerImportCommands(program, io);
  registerExecutionCommands(program, io, setExitCode);
  registerContextCommands(program, io);
  registerAgentCommands(program, io, setExitCode);
  registerProjectCommands(program, io);
  registerLinkCommands(program, io);
  registerConfigCommands(program, io);
  registerLanguageCommand(program, io);
  registerUiCommand(program, io, waitForStop);
  return program;
}

/** Runs the CLI and returns the process exit code; never calls process.exit itself. */
export async function main(argv: string[], io: Io): Promise<number> {
  const json = argv.includes('--json');
  // Machine-readable output stays English, so scripts and agents can rely on it.
  useCliLanguage(json ? 'en' : (io.language ?? 'en'));
  let exitCode: number = EXIT.ok;
  try {
    await buildProgram(io, (code) => (exitCode = code)).parseAsync(argv, { from: 'user' });
    return exitCode;
  } catch (err) {
    if (err instanceof CommanderError) {
      // Help and --version also arrive here through Commander's exit override.
      return err.exitCode === 0 ? EXIT.ok : EXIT.error;
    }
    const pb = isPbError(err) ? err : null;
    if (json) {
      const payload = pb ? pb.toJSON() : { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) };
      io.out(`${JSON.stringify({ error: payload }, null, 2)}\n`);
    } else {
      // A message can repeat what an agent wrote, such as the question that blocks a task.
      const text = tx('error: {message}', { message: pb ? translateText(pb.message) : err instanceof Error ? (err.stack ?? err.message) : String(err) });
      io.err(`${pb ? sentence(text, windowWidth(io)) : shown(text)}\n`);
    }
    return pb ? exitCodeFor(pb.code) : EXIT.error;
  } finally {
    useCliLanguage('en');
  }
}
