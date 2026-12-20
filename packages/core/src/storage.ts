import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DB_FILE, PB_DIR, type ProjectContext } from './context.js';
import { getRecordLanguage } from './record-language.js';

/**
 * What a project's database looks like on disk, for the dashboard's settings page. Read-only:
 * file sizes, applied migrations and row counts of a fixed list of tables.
 */
export interface DatabaseInfo {
  file: string;
  /** brain.db plus its -wal and -shm files. */
  bytes: number;
  /** Schema migrations applied; null when the migrations table cannot be read. */
  migrations: number | null;
  sqliteVersion: string;
  journalMode: string;
  rows: Record<StorageTable, number>;
  /** The latest agent session (an MCP server that connected), if any. */
  lastSession: { actor: string; client: string | null; at: string } | null;
  /** The record language (v1.0); null means English. */
  recordLanguage: string | null;
}

/** Tables worth counting, in the order they are shown. Fixed names, never from input. */
export const STORAGE_TABLES = ['events', 'tasks', 'memory_entries', 'decisions', 'rules', 'approval_requests', 'context_deliveries', 'handoff_notes'] as const;
export type StorageTable = (typeof STORAGE_TABLES)[number];

const size = (file: string): number => {
  try {
    return existsSync(file) ? statSync(file).size : 0;
  } catch {
    return 0;
  }
};

export function databaseInfo(ctx: ProjectContext): DatabaseInfo {
  const db = ctx.conn.sqlite;
  const file = join(ctx.root, PB_DIR, DB_FILE);
  let migrations: number | null = null;
  try {
    migrations = (db.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;
  } catch {
    migrations = null;
  }
  const rows = {} as Record<StorageTable, number>;
  for (const t of STORAGE_TABLES) rows[t] = (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
  const session = db
    .prepare(`SELECT actor, payload, created_at AS at FROM events WHERE project_id = ? AND type = 'session.started' ORDER BY seq DESC LIMIT 1`)
    .get(ctx.projectId) as { actor: string; payload: string; at: string } | undefined;
  let client: string | null = null;
  if (session) {
    try {
      const parsed = JSON.parse(session.payload) as { client?: unknown };
      client = typeof parsed.client === 'string' ? parsed.client : null;
    } catch {
      client = null;
    }
  }
  return {
    file,
    bytes: size(file) + size(`${file}-wal`) + size(`${file}-shm`),
    migrations,
    sqliteVersion: (db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v,
    journalMode: String(db.pragma('journal_mode', { simple: true })),
    rows,
    lastSession: session ? { actor: session.actor, client, at: session.at } : null,
    recordLanguage: getRecordLanguage(ctx),
  };
}
