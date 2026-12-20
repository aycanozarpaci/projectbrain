import { appendEvent, writeTransaction } from '@projectbrain/db';
import { ActorSchema, parseInput } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';
import { nowIso } from './util.js';

/** Records that an agent session connected. Agent identity is self-reported (see Threat model). */
export function recordSession(ctx: ProjectContext, actorInput: string, client: string | null): void {
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  writeTransaction(ctx.db, (tx) => appendEvent(tx, ctx.projectId, { type: 'session.started', actor, payload: { client } }, now));
}

/** Journals `agents install/uninstall`, which edit files outside `.projectbrain/`. */
export function recordIntegration(ctx: ProjectContext, actorInput: string, payload: Record<string, unknown>): void {
  const actor = parseInput(ActorSchema, actorInput);
  const now = nowIso();
  writeTransaction(ctx.db, (tx) => appendEvent(tx, ctx.projectId, { type: 'agents.integration', actor, payload }, now));
}
