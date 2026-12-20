import { formatRef, parseInput, SEARCH_TYPES, SearchInput, type SearchHit, type SearchType } from '@projectbrain/shared';
import type { ProjectContext } from './context.js';

/**
 * Full-text search with SQLite FTS5.
 *
 * The index is a connection-local temporary table rebuilt for each query. Projects hold
 * hundreds to a few thousand rows, so a rebuild takes milliseconds and the index can never
 * drift out of sync with the tables. A persistent, trigger-maintained index can replace this
 * if projects grow much larger.
 */

const DDL = `CREATE VIRTUAL TABLE IF NOT EXISTS temp.pb_search USING fts5(
  ref UNINDEXED, type UNINDEXED, status UNINDEXED, title, body,
  tokenize = 'unicode61 remove_diacritics 2'
)`;

const LIVE = ['proposed', 'active', 'stale'];
const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'not', 'you', 'all', 'can', 'use', 'into', 'out', 'bir', 'için', 'ile', 'olan', 've']);

/** Acceptance criteria are stored as a JSON array; search and snippets use the plain lines. */
function criteriaText(raw: string): string {
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string').join('\n') : raw;
  } catch {
    return raw;
  }
}

/** Turns free text into a safe FTS5 query: quoted prefix terms joined by OR. Returns null if nothing is searchable. */
export function toFtsQuery(text: string, maxTerms = 40): string | null {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  const unique = [...new Set(words)].slice(0, maxTerms);
  return unique.length === 0 ? null : unique.map((w) => `"${w}"*`).join(' OR ');
}

interface IndexRow {
  ref: string;
  type: SearchType;
  status: string;
  title: string;
  body: string;
}

function collectRows(ctx: ProjectContext, includeInactive: boolean): IndexRow[] {
  const db = ctx.conn.sqlite;
  const live = (col: string) => (includeInactive ? '' : ` AND ${col} IN (${LIVE.map((s) => `'${s}'`).join(',')})`);
  const p = ctx.projectId;
  const rows: IndexRow[] = [];

  for (const r of db
    .prepare(`SELECT id, fact_key, summary, value, lifecycle_status AS s FROM memory_entries WHERE project_id = ?${live('lifecycle_status')}`)
    .all(p) as Array<{ id: number; fact_key: string | null; summary: string; value: string | null; s: string }>) {
    rows.push({ ref: formatRef('memory', r.id), type: 'memory', status: r.s, title: r.summary, body: `${r.fact_key ?? ''} ${r.value ?? ''}` });
  }
  for (const r of db
    .prepare(`SELECT id, title, decision, context, consequences, lifecycle_status AS s FROM decisions WHERE project_id = ?${live('lifecycle_status')}`)
    .all(p) as Array<{ id: number; title: string; decision: string; context: string | null; consequences: string | null; s: string }>) {
    rows.push({ ref: formatRef('decision', r.id), type: 'decision', status: r.s, title: r.title, body: [r.decision, r.context, r.consequences].filter(Boolean).join('\n') });
  }
  for (const r of db
    .prepare(`SELECT id, text, scope, severity, lifecycle_status AS s FROM rules WHERE project_id = ?${live('lifecycle_status')}`)
    .all(p) as Array<{ id: number; text: string; scope: string | null; severity: string; s: string }>) {
    rows.push({ ref: formatRef('rule', r.id), type: 'rule', status: r.s, title: r.text, body: `${r.severity} ${r.scope ?? ''}` });
  }
  for (const r of db
    .prepare(`SELECT id, title, description, acceptance_criteria, status AS s FROM tasks WHERE project_id = ?${includeInactive ? '' : " AND status <> 'done'"}`)
    .all(p) as Array<{ id: number; title: string; description: string | null; acceptance_criteria: string; s: string }>) {
    rows.push({ ref: formatRef('task', r.id), type: 'task', status: r.s, title: r.title, body: `${r.description ?? ''}\n${criteriaText(r.acceptance_criteria)}` });
  }
  for (const r of db
    .prepare(`SELECT id, text, answer, status AS s FROM questions WHERE project_id = ?${includeInactive ? '' : " AND status <> 'closed'"}`)
    .all(p) as Array<{ id: number; text: string; answer: string | null; s: string }>) {
    rows.push({ ref: formatRef('question', r.id), type: 'question', status: r.s, title: r.text, body: r.answer ?? '' });
  }
  for (const r of db.prepare('SELECT id, text FROM handoff_notes WHERE project_id = ?').all(p) as Array<{ id: number; text: string }>) {
    rows.push({ ref: formatRef('handoff', r.id), type: 'handoff', status: 'note', title: r.text.slice(0, 120), body: r.text });
  }
  return rows;
}

function rebuildIndex(ctx: ProjectContext, includeInactive: boolean): void {
  const db = ctx.conn.sqlite;
  db.exec(DDL);
  const rows = collectRows(ctx, includeInactive);
  const insert = db.prepare('INSERT INTO temp.pb_search (ref, type, status, title, body) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    db.exec('DELETE FROM temp.pb_search');
    for (const r of rows) insert.run(r.ref, r.type, r.status, r.title, r.body);
  })();
}

function runQuery(ctx: ProjectContext, fts: string, types: readonly SearchType[], limit: number): SearchHit[] {
  const placeholders = types.map(() => '?').join(',');
  const rows = ctx.conn.sqlite
    .prepare(
      `SELECT ref, type, status, title,
              snippet(pb_search, 4, '[', ']', '…', 12) AS snippet,
              bm25(pb_search, 0, 0, 0, 2.0, 1.0) AS rank
         FROM temp.pb_search
        WHERE pb_search MATCH ? AND type IN (${placeholders})
        ORDER BY rank, ref
        LIMIT ?`,
    )
    .all(fts, ...types, limit) as Array<{ ref: string; type: string; status: string; title: string; snippet: string; rank: number }>;
  return rows.map((r) => ({
    ref: r.ref,
    type: r.type,
    status: r.status,
    title: r.title,
    snippet: r.snippet,
    score: Math.round(-r.rank * 1000) / 1000,
  }));
}

/** `pb_memory search` and `projectbrain search`. */
export function search(ctx: ProjectContext, input: unknown): SearchHit[] {
  const data = parseInput(SearchInput, input);
  const fts = toFtsQuery(data.query);
  if (fts === null) return [];
  rebuildIndex(ctx, data.includeInactive);
  return runQuery(ctx, fts, data.types ?? SEARCH_TYPES, data.limit);
}

/** Relevance rank (0 = best) of live items for a piece of text, used by the context engine. */
export function relevanceRanks(ctx: ProjectContext, text: string, types: readonly SearchType[]): Map<string, number> {
  const fts = toFtsQuery(text);
  const ranks = new Map<string, number>();
  if (fts === null) return ranks;
  rebuildIndex(ctx, false);
  runQuery(ctx, fts, types, 500).forEach((hit, i) => ranks.set(hit.ref, i));
  return ranks;
}
