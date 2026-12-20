import type { Command } from 'commander';
import { openProject, type ProjectContext } from '@projectbrain/core';
import { createConfirmationCode, type HumanConfirmation } from '@projectbrain/core/trusted';
import { parseRef, PbError, type RefEntity } from '@projectbrain/shared';
import { tx } from '../i18n.js';
import type { Io } from '../io.js';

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
