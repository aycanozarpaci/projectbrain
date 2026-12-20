import { PbError, type LifecycleStatus, msg } from '@projectbrain/shared';

/** Allowed lifecycle moves for memory entries, decisions and rules. */
const TRANSITIONS: Readonly<Record<LifecycleStatus, readonly LifecycleStatus[]>> = {
  proposed: ['active', 'rejected'],
  active: ['stale', 'superseded', 'archived'],
  stale: ['active', 'superseded', 'archived'],
  superseded: [],
  archived: [],
  rejected: [],
};

export function canTransition(from: LifecycleStatus, to: LifecycleStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertLifecycleTransition(ref: string, from: LifecycleStatus, to: LifecycleStatus): void {
  if (!canTransition(from, to)) {
    throw new PbError('INVALID_TRANSITION', msg('{ref} cannot move from {from} to {to}', { ref, from, to }), { ref, from, to });
  }
}
