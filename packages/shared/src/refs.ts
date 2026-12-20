import { PbError } from './errors.js';
import { msg } from './messages.js';

/** Human-friendly references such as T-12 or D-3, used by the CLI and later by MCP. */
export const REF_PREFIXES = {
  T: 'task',
  Q: 'question',
  D: 'decision',
  R: 'rule',
  M: 'memory',
  A: 'approval',
  H: 'handoff',
  P: 'phase',
  E: 'evidence',
  I: 'import',
} as const;
export type RefPrefix = keyof typeof REF_PREFIXES;
export type RefEntity = (typeof REF_PREFIXES)[RefPrefix];

const ENTITY_TO_PREFIX = Object.fromEntries(
  Object.entries(REF_PREFIXES).map(([p, e]) => [e, p]),
) as Record<RefEntity, RefPrefix>;

export interface Ref {
  entity: RefEntity;
  id: number;
}

export function formatRef(entity: RefEntity, id: number): string {
  return `${ENTITY_TO_PREFIX[entity]}-${id}`;
}

/**
 * Parses "T-12", "t12" or, when `expected` is given, a bare "12".
 * Throws a VALIDATION error for anything else.
 */
export function parseRef(input: string, expected?: RefEntity): Ref {
  const trimmed = input.trim();
  const match = /^([A-Za-z])-?(\d+)$/.exec(trimmed);
  let ref: Ref | undefined;
  if (match) {
    const prefix = match[1]!.toUpperCase() as RefPrefix;
    const entity = REF_PREFIXES[prefix];
    if (entity !== undefined) ref = { entity, id: Number(match[2]) };
  } else if (expected !== undefined && /^\d+$/.test(trimmed)) {
    ref = { entity: expected, id: Number(trimmed) };
  }
  if (ref === undefined || !Number.isSafeInteger(ref.id) || ref.id < 1) {
    throw new PbError('VALIDATION', msg('"{input}" is not a valid reference (expected e.g. T-1, D-2)', { input }));
  }
  if (expected !== undefined && ref.entity !== expected) {
    throw new PbError(
      'VALIDATION',
      msg('"{input}" refers to a {entity}, expected a {expected} ({prefix}-n)', { input, entity: ref.entity, expected, prefix: ENTITY_TO_PREFIX[expected] }),
    );
  }
  return ref;
}
