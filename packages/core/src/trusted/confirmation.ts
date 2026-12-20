import { randomInt } from 'node:crypto';
import { ActorSchema, parseInput, PbError, msg } from '@projectbrain/shared';

export type ConfirmationChannel = 'cli-tty' | 'ui-session';

/**
 * Proof-of-presence: collected by the CLI on an interactive terminal (`cli-tty`), or by the
 * dashboard in a session that a person opened from such a terminal (`ui-session`).
 */
export interface HumanConfirmation {
  channel: ConfirmationChannel;
  /** The code the person typed; it matched the one displayed. */
  code: string;
  actor: string;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A short random code the person must type back, so a confirmation cannot be a reflexive "y". */
export function createConfirmationCode(length = 6): string {
  let code = '';
  for (let i = 0; i < length; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** Checks the confirmation; only approve and reject also accept the dashboard channel. */
export function assertConfirmation(c: HumanConfirmation, allowed: readonly ConfirmationChannel[] = ['cli-tty']): string {
  if (!allowed.includes(c.channel) || !/^[A-Z0-9]{4,}$/.test(c.code)) {
    throw new PbError('NON_INTERACTIVE', msg('a human confirmation from an interactive terminal is required'));
  }
  return parseInput(ActorSchema, c.actor);
}

