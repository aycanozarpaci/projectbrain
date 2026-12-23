import type { Command } from 'commander';
import { foreignProject, openProject, type ProjectContext } from '@projectbrain/core';
import { createConfirmationCode, trustProject, type HumanConfirmation } from '@projectbrain/core/trusted';
import { parseRef, PbError, type RefEntity } from '@projectbrain/shared';
import { tx } from '../i18n.js';
import type { Io } from '../io.js';
import { DEFAULT_COLUMNS, inline, longNotice, markedRows, marksLegend, type Entry } from '../agent-text.js';
import { paint } from '../color.js';

export interface CommonOptions {
  json?: boolean;
  as: string;
}

export const DEFAULT_ACTOR = 'cli:user';

/** --json and --as <actor>, so agents that use the shell are recorded as themselves. */
export function withCommon(cmd: Command, { actor = true }: { actor?: boolean } = {}): Command {
  cmd.option('--json', 'print machine-readable JSON');
  if (actor) cmd.option('--as <actor>', 'who is acting, e.g. agent:codex', DEFAULT_ACTOR);
  return cmd;
}

/** Opens the project found from the working directory, runs `fn`, always closes it. */
export async function withProject<T>(io: Io, fn: (ctx: ProjectContext) => T | Promise<T>): Promise<T> {
  const ctx = openProject(io.cwd);
  try {
    return await fn(ctx);
  } finally {
    ctx.close();
  }
}

/** A yes or no at the terminal; Enter means `byDefault`. The question already shows the choices. */
export async function askYesNo(io: Io, question: string, byDefault: boolean): Promise<boolean> {
  const answer = (await io.prompter.ask(`${question} `)).trim();
  if (answer === '') return byDefault;
  return new RegExp(`^(y(es)?|${tx('y(es)?')})$`, 'i').test(answer);
}

export function refId(input: string, entity: RefEntity): number {
  return parseRef(input, entity).id;
}

/**
 * The only way to obtain a HumanConfirmation: an interactive terminal on both ends and the
 * person typing back a random code. There is deliberately no flag or variable that skips it.
 */
export async function confirmHuman(io: Io, details: string[], action: string): Promise<HumanConfirmation> {
  // `action` is already in the person's language: it finishes the sentence "Type CODE to …".
  if (!io.prompter.isInteractive()) {
    throw new PbError(
      'NON_INTERACTIVE',
      tx('"{action}" must be confirmed by a person in an interactive terminal; it cannot be piped, scripted or granted through MCP. Nothing was changed.', { action }),
    );
  }
  const code = createConfirmationCode();
  // Details go to stderr so that --json output on stdout stays machine-readable.
  io.err(`${details.join('\n')}\n\n`);
  const answer = await io.prompter.ask(`${tx('Type {code} to {action}:', { code, action })} `);
  if (answer.trim().toUpperCase() !== code) {
    throw new PbError('CONFIRMATION_MISMATCH', tx('the confirmation code did not match; nothing was changed'));
  }
  return { channel: 'cli-tty', code, actor: DEFAULT_ACTOR };
}

/**
 * A database that was not made on this computer (it came with a clone or a template, or the folder
 * was moved) opens only after a person at a terminal saw what it would tell agents and accepted it. Without a
 * terminal nothing happens here, and opening it fails with FOREIGN_DATABASE.
 */
export async function askAboutForeignProject(io: Io, root: string): Promise<void> {
  if (!io.prompter.isInteractive()) return;
  const f = foreignProject(root);
  if (f === null) return;
  const titles: Record<(typeof f.sections)[number]['table'], string> = {
    project_links: tx('Linked projects'),
    imports: tx('Import packages'),
    approval_requests: tx('Approval requests'),
    tasks: tx('Tasks'),
    task_evidence: tx('Task evidence'),
    phases: tx('Phases'),
    questions: tx('Questions'),
    handoff_notes: tx('Handoff notes'),
    memory_entries: tx('Memory'),
    decisions: tx('Decisions'),
    rules: tx('Rules'),
  };
  const marked = (entries: Entry[]) => markedRows(entries, io.columns ?? DEFAULT_COLUMNS, paint(io.color).dim);
  const content = f.sections.map(({ table, rows }) => ({ title: `${titles[table]} (${rows.length})`, rows: marked(rows.map((r) => ({ text: `- [${inline(r.label)}] ${r.texts.join('\n')}` }))) }));
  // First, because the binding records stand last, next to the question.
  if (f.otherTexts.length > 0) content.unshift({ title: `${tx('Names, file paths and other short texts')} (${f.otherTexts.length})`, rows: marked(f.otherTexts.map((o) => ({ text: `- [${o.columns.join(', ')}] ${o.text}` }))) });
  const confirmation = await confirmHuman(
    io,
    [
      tx('This ProjectBrain database was not created in this folder on this computer: {file}', { file: f.file }),
      tx('It came with a repository or a template, or the project folder was moved. If you accept it, agents here follow its rules and decisions as if you had approved them.'),
      '',
      marksLegend(),
      ...marked([{ text: tx('Name: {name}', { name: f.project?.name ?? '-' }) }]),
      ...content.flatMap(({ title, rows }) => ['', title, ...rows]),
      ...(f.missing.length > 0 ? ['', tx('Not in this file, because an older ProjectBrain made it: {list}', { list: f.missing.join(', ') })] : []),
      '',
      ...longNotice(content.reduce((n, s) => n + s.rows.length + 2, 0), io.rows),
      tx('ProjectBrain cannot tell whether these rules and decisions are safe or who wrote them. Once you accept, the project opens here without asking again.'),
      tx('If you did not expect this file, press Ctrl+C and delete it.'),
    ],
    tx('accept this database'),
  );
  trustProject(root, confirmation, f.digest);
}
