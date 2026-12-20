import { msg } from './messages.js';

export const ERROR_CODES = [
  'NOT_INITIALIZED',
  'NOT_FOUND',
  'VALIDATION',
  'VERSION_CONFLICT',
  'INVALID_TRANSITION',
  'INVALID_STATE',
  'NON_INTERACTIVE',
  'CONFIRMATION_MISMATCH',
  'SECRET_ACCESS',
  'OUTSIDE_ROOT',
  'DEPENDENCY_CYCLE',
  'GATE_FAILED',
  'REVIEW_REQUIRED',
  'PROJECT_MISMATCH',
  'REGISTRY_INVALID',
  'REGISTRY_BUSY',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Structured error shared by core, CLI and (later) MCP. */
export class PbError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'PbError';
    this.code = code;
    this.details = details;
  }

  toJSON(): { code: ErrorCode; message: string; details?: Record<string, unknown> } {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}

export class VersionConflictError extends PbError {
  constructor(entity: string, id: number, expected: number, actual: number | undefined) {
    super(
      'VERSION_CONFLICT',
      actual === undefined
        ? msg('{entity} {id} does not exist', { entity, id })
        : msg('{entity} {id} is at version {actual}, expected {expected}; re-read it and retry', { entity, id, actual, expected }),
      { entity, id, expected, actual },
    );
    this.name = 'VersionConflictError';
  }
}

export function isPbError(err: unknown): err is PbError {
  return err instanceof PbError;
}
