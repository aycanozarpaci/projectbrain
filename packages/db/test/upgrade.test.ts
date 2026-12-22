import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { BACKUP_FILE, openDatabase } from '../src/connection.js';

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

/** A copy of the migrations folder that stops after the first `count` migrations. */
function migrationsUpTo(dir: string, count: number): string {
  const target = join(dir, 'migrations');
  cpSync(MIGRATIONS, target, { recursive: true });
  const journalPath = join(target, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal));
  return target;
}

describe('database upgrades', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('upgrades a Sprint 3 database in place and keeps its data', () => {
    dir = mkdtempSync(join(tmpdir(), 'pb-upgrade-'));
    const file = join(dir, 'brain.db');
    const old = new Database(file);
    migrate(drizzle(old), { migrationsFolder: migrationsUpTo(dir, 3) });
    old.prepare("INSERT INTO projects (name, created_at) VALUES ('app', '2026-01-01T00:00:00.000Z')").run();
    old
      .prepare(
        "INSERT INTO tasks (project_id, title, status, acceptance_criteria, created_by, version, created_at, updated_at) VALUES (1, 'Old task', 'in_progress', '[\"works\"]', 'cli:user', 3, 'x', 'x')",
      )
      .run();
    old.close();

    const conn = openDatabase(file);
    try {
      const task = conn.sqlite.prepare('SELECT title, status, version, phase_id, requires_review, evidence_round FROM tasks').get();
      expect(task).toEqual({ title: 'Old task', status: 'in_progress', version: 3, phase_id: null, requires_review: 0, evidence_round: 1 });
      const tables = (conn.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((t) => t.name);
      expect(tables).toEqual(expect.arrayContaining(['phases', 'task_dependencies', 'task_evidence']));
      expect(conn.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      conn.close();
    }
  });

  it('keeps one copy of the database from before the upgrade', () => {
    dir = mkdtempSync(join(tmpdir(), 'pb-upgrade-'));
    const file = join(dir, 'brain.db');
    const backup = join(dir, BACKUP_FILE);
    const old = new Database(file);
    migrate(drizzle(old), { migrationsFolder: migrationsUpTo(dir, 4) });
    old.prepare("INSERT INTO projects (name, created_at) VALUES ('app', '2026-01-01T00:00:00.000Z')").run();
    old.close();
    writeFileSync(backup, 'left by an earlier upgrade');

    openDatabase(file).close();
    const read = () => {
      const copy = new Database(backup, { readonly: true });
      try {
        return { name: copy.prepare('SELECT name FROM projects').pluck().get(), migrations: copy.prepare('SELECT count(*) FROM __drizzle_migrations').pluck().get() };
      } finally {
        copy.close();
      }
    };
    expect(read()).toEqual({ name: 'app', migrations: 4 });
    // Opening it again changes nothing, so the copy stays the one from before the upgrade.
    openDatabase(file).close();
    expect(read()).toEqual({ name: 'app', migrations: 4 });
    expect(readdirSync(dir).filter((f) => f.startsWith('brain.') && f.includes('upgrade'))).toEqual([BACKUP_FILE]);
  });

  it('makes no copy for a new database', () => {
    dir = mkdtempSync(join(tmpdir(), 'pb-upgrade-'));
    openDatabase(join(dir, 'brain.db')).close();
    expect(existsSync(join(dir, BACKUP_FILE))).toBe(false);
  });

  it('does not open a database of a newer ProjectBrain', () => {
    dir = mkdtempSync(join(tmpdir(), 'pb-upgrade-'));
    const file = join(dir, 'brain.db');
    const conn = openDatabase(file);
    conn.sqlite.prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('later', 9999999999999)").run();
    conn.close();
    expect(() => openDatabase(file)).toThrow(/newer version of ProjectBrain/);
  });

  it('gives projects created before Sprint 5 a unique uid', () => {
    dir = mkdtempSync(join(tmpdir(), 'pb-upgrade-'));
    const file = join(dir, 'brain.db');
    const old = new Database(file);
    migrate(drizzle(old), { migrationsFolder: migrationsUpTo(dir, 4) });
    old.prepare("INSERT INTO projects (name, created_at) VALUES ('app', '2026-01-01T00:00:00.000Z')").run();
    old.close();

    const conn = openDatabase(file);
    try {
      const row = conn.sqlite.prepare('SELECT name, uid FROM projects').get() as { name: string; uid: string };
      expect(row.name).toBe('app');
      expect(row.uid).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      conn.close();
    }
  });
});
