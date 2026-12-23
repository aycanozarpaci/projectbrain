import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { msg, PbError } from '@projectbrain/shared';
import * as schema from './schema.js';

export type Schema = typeof schema;
export type Db = BetterSQLite3Database<Schema>;
/** Either the database or an open transaction; repository code accepts both. */
export type Executor = BaseSQLiteDatabase<'sync', Database.RunResult, Schema>;

export interface Connection {
  readonly db: Db;
  readonly sqlite: Database.Database;
  readonly file: string;
  close(): void;
}

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

export interface OpenOptions {
  /** Runs before anything in the file is used or changed; when it throws, the file is closed again. */
  check?(sqlite: Database.Database): void;
  /** Runs `run` while no other process migrates this database. */
  migrating?(run: () => void): void;
}

/** The latest migration a database has, or 0 for a new one. */
const migratedTo = (sqlite: Database.Database): number =>
  sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'").get() === undefined
    ? 0
    : Number(sqlite.prepare('SELECT max(created_at) FROM __drizzle_migrations').pluck().get());

/** The database as it was before its latest upgrade, next to it. */
export const BACKUP_FILE = 'brain.before-upgrade.db';

/** Written under another name first, so that a stopped copy never replaces a good one. */
function backUp(sqlite: Database.Database, file: string): void {
  const target = join(dirname(file), BACKUP_FILE);
  const unfinished = `${target}.tmp`;
  rmSync(unfinished, { force: true });
  sqlite.prepare('VACUUM INTO ?').run(unfinished);
  renameSync(unfinished, target);
}

/**
 * Opens (and creates if needed) a ProjectBrain database and applies pending migrations.
 * WAL + busy_timeout let several CLI and MCP processes share the file.
 */
export function openDatabase(file: string, { check, migrating = (run) => run() }: OpenOptions = {}): Connection {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const sqlite = new Database(file);
  const db = drizzle(sqlite, { schema });
  try {
    sqlite.pragma('busy_timeout = 5000');
    check?.(sqlite);
    const last = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER }).at(-1)!.folderMillis;
    if (migratedTo(sqlite) > last) {
      throw new PbError('DATABASE_NEWER', msg('{file} was made by a newer version of ProjectBrain than this one. Nothing was changed; update ProjectBrain to use it.', { file }), { file });
    }
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('synchronous = NORMAL');
    if (migratedTo(sqlite) < last) {
      migrating(() => {
        // Another process may have done it while this one waited; its copy is the one to keep.
        const from = migratedTo(sqlite);
        if (from > 0 && from < last && file !== ':memory:') backUp(sqlite, file);
        migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
      });
    }
  } catch (err) {
    sqlite.close();
    throw err;
  }
  return {
    db,
    sqlite,
    file,
    close: () => sqlite.close(),
  };
}

/**
 * Puts the write-ahead log into the database file, so that the one file holds everything. False
 * when another process has the database open: SQLite then keeps the log.
 */
export function foldIntoOneFile({ sqlite }: Connection): boolean {
  try {
    return sqlite.pragma('journal_mode = DELETE', { simple: true }) === 'delete';
  } catch (err) {
    if (/^SQLITE_(BUSY|LOCKED)/.test((err as { code?: string }).code ?? '')) return false;
    throw err;
  }
}

/** Runs `fn` in an IMMEDIATE transaction so concurrent writers wait instead of failing mid-way. */
export function writeTransaction<T>(db: Db, fn: (tx: Executor) => T): T {
  return db.transaction((tx) => fn(tx), { behavior: 'immediate' });
}
