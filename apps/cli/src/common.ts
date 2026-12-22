import { resolve } from 'node:path';
import { InvalidArgumentError } from 'commander';
import type { ErrorCode } from '@projectbrain/shared';
import { tx } from './i18n.js';
import type { Io } from './io.js';

export const EXIT = {
  ok: 0,
  error: 1,
  notInitialized: 2,
  refused: 3,
  conflict: 4,
  /** `doctor` found at least one error. */
  problems: 5,
} as const;

export function exitCodeFor(code: ErrorCode): number {
  switch (code) {
    case 'NOT_INITIALIZED':
      return EXIT.notInitialized;
    case 'NON_INTERACTIVE':
    case 'CONFIRMATION_MISMATCH':
    case 'FOREIGN_DATABASE':
      return EXIT.refused;
    case 'VERSION_CONFLICT':
    case 'APPROVAL_STALE':
      return EXIT.conflict;
    default:
      return EXIT.error;
  }
}

export function intOption(min: number, max: number) {
  return (value: string): number => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new InvalidArgumentError(tx('expected an integer between {min} and {max}', { min, max }));
    }
    return n;
  };
}

/** How wide lines may get: as the window a person reads them in, or unlimited for scripts and agents. */
export const windowWidth = (io: Io): number => (io.prompter.isInteractive() ? (io.columns ?? Infinity) : Infinity);

/** Prints either JSON (for agents and scripts) or the human formatting. */
export function emit<T>(io: Io, json: boolean | undefined, data: T, human: (d: T) => string): void {
  io.out(json ? `${JSON.stringify(data, null, 2)}\n` : human(data));
}

export function resolveFrom(io: Io, dir: string): string {
  return resolve(io.cwd, dir);
}
