import { and, asc, eq } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction } from '@projectbrain/db';
import { ActorSchema, parseInput, PbError, type DecisionView, type RuleView, msg } from '@projectbrain/shared';
import { openProject, type ProjectContext } from './context.js';
import { listDecisions, listRules } from './queries.js';
import { projectbrainHome, readRegistry, resolveProjectRef } from './registry.js';
import { nowIso } from './util.js';

/**
 * Linked projects: a person may link related repositories (for example a SaaS and its
 * plugins) so that agents in one see the other's active decisions and rules. Read-only: nothing
 * here ever writes to a linked project, and no MCP tool can add or remove a link.
 */

export interface LinkView {
  uid: string;
  name: string;
  /** Root from the registry, or null when the linked project is no longer registered. */
  root: string | null;
  createdBy: string;
  createdAt: string;
}

export interface LinkedKnowledge {
  uid: string;
  name: string;
  root: string | null;
  /** False when the project cannot be found or opened; `problem` says why. */
  available: boolean;
  problem: string | null;
  decisions: DecisionView[];
  rules: RuleView[];
}

export function listLinks(ctx: ProjectContext, home = projectbrainHome()): LinkView[] {
  const rows = ctx.db
    .select()
    .from(tables.projectLinks)
    .where(eq(tables.projectLinks.projectId, ctx.projectId))
    .orderBy(asc(tables.projectLinks.linkedName))
    .all();
  // The registry is read only when there are links, so a broken registry never affects others.
  const registry = rows.length === 0 ? [] : readRegistry(home);
  return rows.map((l) => {
      const entry = registry.find((p) => p.uid === l.linkedUid);
      return { uid: l.linkedUid, name: entry?.name ?? l.linkedName, root: entry?.root ?? null, createdBy: l.createdBy, createdAt: l.createdAt };
    });
}

/** Links a registered project to this one. Idempotent. */
export function addLink(ctx: ProjectContext, ref: string, cwd: string, actorInput: string, home = projectbrainHome()): LinkView {
  const actor = parseInput(ActorSchema, actorInput);
  const { root, entry } = resolveProjectRef(ref, cwd, home);
  if (entry === null) throw new PbError('NOT_FOUND', msg('{dir} is not registered; run "projectbrain projects add" there first', { dir: root }));
  if (entry.uid === ctx.uid) throw new PbError('VALIDATION', msg('a project cannot be linked to itself'));
  const now = nowIso();
  writeTransaction(ctx.db, (tx) => {
    const l = tables.projectLinks;
    const existing = tx.select().from(l).where(and(eq(l.projectId, ctx.projectId), eq(l.linkedUid, entry.uid))).get();
    if (existing !== undefined) return;
    tx.insert(l).values({ projectId: ctx.projectId, linkedUid: entry.uid, linkedName: entry.name, createdBy: actor, createdAt: now }).run();
    appendEvent(tx, ctx.projectId, { type: 'link.added', actor, payload: { uid: entry.uid, name: entry.name } }, now);
  });
  return listLinks(ctx, home).find((x) => x.uid === entry.uid)!;
}

/** Removes a link by name, uid, uid prefix or path of the linked project. */
export function removeLink(ctx: ProjectContext, ref: string, cwd: string, actorInput: string, home = projectbrainHome()): LinkView {
  const actor = parseInput(ActorSchema, actorInput);
  const links = listLinks(ctx, home);
  const wanted = ref.trim().toLowerCase();
  let link = links.find((x) => x.uid === wanted || x.name.toLowerCase() === wanted || (wanted.length >= 6 && x.uid.startsWith(wanted)));
  if (link === undefined) {
    try {
      const { entry } = resolveProjectRef(ref, cwd, home);
      link = links.find((x) => x.uid === entry?.uid);
    } catch {
      // Fall through to the not-found error below.
    }
  }
  if (link === undefined) throw new PbError('NOT_FOUND', msg('"{ref}" is not linked to {project}', { ref, project: ctx.projectName }));
  const found = link;
  writeTransaction(ctx.db, (tx) => {
    tx.delete(tables.projectLinks).where(and(eq(tables.projectLinks.projectId, ctx.projectId), eq(tables.projectLinks.linkedUid, found.uid))).run();
    appendEvent(tx, ctx.projectId, { type: 'link.removed', actor, payload: { uid: found.uid, name: found.name } }, nowIso());
  });
  return found;
}

/** Active decisions and rules of every linked project, read without writing to them. */
export function linkedKnowledge(ctx: ProjectContext, home = projectbrainHome()): LinkedKnowledge[] {
  return listLinks(ctx, home).map((l) => {
    const base = { uid: l.uid, name: l.name, root: l.root, decisions: [], rules: [] };
    if (l.root === null) return { ...base, available: false, problem: 'not in the project registry any more' };
    let other: ProjectContext;
    try {
      other = openProject(l.root);
    } catch (err) {
      return { ...base, available: false, problem: err instanceof Error ? err.message : String(err) };
    }
    try {
      if (other.uid !== l.uid) return { ...base, available: false, problem: `${l.root} now holds a different project` };
      return { ...base, available: true, problem: null, decisions: listDecisions(other, ['active']), rules: listRules(other, ['active']) };
    } finally {
      other.close();
    }
  });
}
