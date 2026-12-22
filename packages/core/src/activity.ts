import type { ProjectContext } from './context.js';
import { SAVINGS_METHOD } from './savings.js';

/** What one agent did in this project, from the journal and the recorded context deliveries. */
export interface AgentActivity {
  /** e.g. "agent:claude-code"; self-reported by the agent (see Threat model). */
  actor: string;
  /** The MCP client of its latest session, e.g. "claude-code@2.1.0". */
  client: string | null;
  sessions: number;
  firstSeenAt: string;
  lastActiveAt: string;
  /** Type of its latest journal event, e.g. "task.status_changed"; null when it only read context. */
  lastAction: string | null;
  contexts: number;
  savedTokens: number;
}

/**
 * Every agent that connected to or acted in this project, most recently active first. Read-only.
 * Actors are those starting with "agent:"; people ("cli:user", "ui:user") are not listed.
 */
export function agentActivity(ctx: ProjectContext): AgentActivity[] {
  const db = ctx.conn.sqlite;
  const p = ctx.projectId;
  const events = db
    .prepare(
      `SELECT actor,
              sum(CASE WHEN type = 'session.started' THEN 1 ELSE 0 END) AS sessions,
              min(created_at) AS first,
              max(created_at) AS last
         FROM events WHERE project_id = ? AND actor LIKE 'agent:%' GROUP BY actor`,
    )
    .all(p) as Array<{ actor: string; sessions: number; first: string; last: string }>;
  const deliveries = db
    .prepare(
      // Every context counts as a read; savings only from the current measurement (see savings.ts).
      `SELECT actor, count(*) AS n, sum(CASE WHEN method = ? THEN equivalent_tokens - delivered_tokens ELSE 0 END) AS saved,
              min(created_at) AS first, max(created_at) AS last
         FROM context_deliveries WHERE project_id = ? AND actor LIKE 'agent:%' AND kind = 'context' GROUP BY actor`,
    )
    .all(SAVINGS_METHOD, p) as Array<{ actor: string; n: number; saved: number; first: string; last: string }>;
  const latest = db.prepare(`SELECT type, payload FROM events WHERE project_id = ? AND actor = ? ORDER BY seq DESC LIMIT 1`);
  const latestSession = db.prepare(`SELECT payload FROM events WHERE project_id = ? AND actor = ? AND type = 'session.started' ORDER BY seq DESC LIMIT 1`);

  const byActor = new Map<string, AgentActivity>();
  for (const e of events) {
    byActor.set(e.actor, { actor: e.actor, client: null, sessions: e.sessions, firstSeenAt: e.first, lastActiveAt: e.last, lastAction: null, contexts: 0, savedTokens: 0 });
  }
  for (const d of deliveries) {
    const a = byActor.get(d.actor) ?? { actor: d.actor, client: null, sessions: 0, firstSeenAt: d.first, lastActiveAt: d.last, lastAction: null, contexts: 0, savedTokens: 0 };
    a.contexts = d.n;
    a.savedTokens = d.saved;
    if (d.first < a.firstSeenAt) a.firstSeenAt = d.first;
    if (d.last > a.lastActiveAt) a.lastActiveAt = d.last;
    byActor.set(d.actor, a);
  }
  const eventLast = new Map(events.map((e) => [e.actor, e.last]));
  for (const a of byActor.values()) {
    const last = latest.get(p, a.actor) as { type: string } | undefined;
    // A context read after the agent's last journal event is its latest action.
    const lastEvent = eventLast.get(a.actor);
    a.lastAction = a.contexts > 0 && (lastEvent === undefined || a.lastActiveAt > lastEvent) ? 'context.delivered' : (last?.type ?? null);
    const session = latestSession.get(p, a.actor) as { payload: string } | undefined;
    if (session) {
      try {
        const payload = JSON.parse(session.payload) as { client?: unknown };
        a.client = typeof payload.client === 'string' ? payload.client : null;
      } catch {
        a.client = null;
      }
    }
  }
  return [...byActor.values()].sort((x, y) => y.lastActiveAt.localeCompare(x.lastActiveAt));
}

/** Who is working on a task: the agent behind its latest step, and whether that agent is active now. */
export interface TaskWorker {
  actor: string;
  /** When the agent last touched this task (moved it, recorded evidence, left a note, edited it). */
  touchedAt: string;
  /** When the agent was last active anywhere in this project (journal or context read). */
  lastActiveAt: string;
  /** Type of that step, e.g. "task.evidence_added". */
  step: string;
  /** Active within `activeMinutes`: shown as working now. */
  active: boolean;
}

/** An agent counts as working now when it acted in the project this recently. */
export const WORKING_MINUTES = 10;

/**
 * The agent working on each of these tasks (refs like "T-3"), read from the journal: the actor of
 * the latest agent step on the task. ProjectBrain has no assignee field; this is derived, read-only,
 * and as trustworthy as the self-reported actor names (see Threat model). Tasks no agent touched
 * are left out.
 */
export function taskWorkers(ctx: ProjectContext, refs: readonly string[], now = Date.now(), activeMinutes = WORKING_MINUTES): Map<string, TaskWorker> {
  const out = new Map<string, TaskWorker>();
  const wanted = [...new Set(refs)].filter((r) => /^T-\d+$/.test(r));
  if (!wanted.length) return out;
  const db = ctx.conn.sqlite;
  const marks = wanted.map(() => '?').join(', ');
  // Status changes and edits carry the task in "ref"; evidence and notes carry it in "task".
  const rows = db
    .prepare(
      `SELECT actor, type, created_at AS at,
              CASE WHEN type IN ('task.status_changed', 'task.updated') THEN json_extract(payload, '$.ref') ELSE json_extract(payload, '$.task') END AS task
         FROM events
        WHERE project_id = ? AND actor LIKE 'agent:%'
          AND type IN ('task.status_changed', 'task.updated', 'task.evidence_added', 'handoff.noted')
          AND (CASE WHEN type IN ('task.status_changed', 'task.updated') THEN json_extract(payload, '$.ref') ELSE json_extract(payload, '$.task') END) IN (${marks})
        ORDER BY seq DESC`,
    )
    .all(ctx.projectId, ...wanted) as Array<{ actor: string; type: string; at: string; task: string }>;
  if (!rows.length) return out;
  const last = new Map(agentActivity(ctx).map((a) => [a.actor, a.lastActiveAt]));
  for (const r of rows) {
    if (out.has(r.task)) continue;
    const lastActiveAt = last.get(r.actor) ?? r.at;
    const active = now - Date.parse(lastActiveAt) < activeMinutes * 60_000;
    out.set(r.task, { actor: r.actor, touchedAt: r.at, lastActiveAt, step: r.type, active });
  }
  return out;
}
