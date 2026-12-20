import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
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

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

/**
 * Opens (and creates if needed) a ProjectBrain database and applies pending migrations.
 * WAL + busy_timeout let several CLI and MCP processes share the file.
 */
export function openDatabase(file: string): Connection {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('synchronous = NORMAL');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return {
    db,
    sqlite,
    file,
    close: () => sqlite.close(),
  };
}

/** Runs `fn` in an IMMEDIATE transaction so concurrent writers wait instead of failing mid-way. */
export function writeTransaction<T>(db: Db, fn: (tx: Executor) => T): T {
  return db.transaction((tx) => fn(tx), { behavior: 'immediate' });
}
