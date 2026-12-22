import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { appendEvent, tables, writeTransaction, type Connection, type Db } from '@projectbrain/db';
import { PbError, msg } from '@projectbrain/shared';
import { createFsReader, type SourceReader } from './discovery/reader.js';
import { cleanOldDatabase } from './discovery/stored-versions.js';
import { createKnown, openKnown, refuseForeign } from './known-projects.js';
import { nowIso } from './util.js';

export const PB_DIR = '.projectbrain';
export const DB_FILE = 'brain.db';
export const DB_RELATIVE_PATH = `${PB_DIR}/${DB_FILE}`;

/** An open project: the database plus the repository it describes. */
export interface ProjectContext {
  readonly root: string;
  readonly projectId: number;
  readonly projectName: string;
  /** Stable random id of the project (32 hex characters). */
  readonly uid: string;
  readonly conn: Connection;
  readonly db: Db;
  readonly reader: SourceReader;
  close(): void;
}

/** Walks up from `start` to the nearest directory that holds `.projectbrain/brain.db`. */
export function findProjectRoot(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, PB_DIR, DB_FILE))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export const newProjectUid = (): string => randomBytes(16).toString('hex');

function contextFor(root: string, conn: Connection, project: { id: number; name: string; uid: string | null }): ProjectContext {
  let uid = project.uid;
  if (uid === null) {
    // Migration 0004 backfills uids; this only covers a row inserted by an older binary since.
    uid = newProjectUid();
    writeTransaction(conn.db, (tx) => tx.update(tables.projects).set({ uid }).where(eq(tables.projects.id, project.id)).run());
  }
  cleanOldDatabase(conn, project.id);
  return {
    root,
    projectId: project.id,
    projectName: project.name,
    uid,
    conn,
    db: conn.db,
    reader: createFsReader(root),
    close: () => conn.close(),
  };
}

/**
 * Opens an initialized project found from `start`, or throws NOT_INITIALIZED; a database that came
 * from somewhere else throws FOREIGN_DATABASE until a person accepts it (known-projects.ts).
 */
export function openProject(start: string): ProjectContext {
  const root = findProjectRoot(start);
  if (root === null) {
    throw new PbError('NOT_INITIALIZED', msg('no ProjectBrain project found in {dir} or its parents; run "projectbrain init"', { dir: resolve(start) }));
  }
  const conn = openKnown(root);
  const project = conn?.db.select().from(tables.projects).orderBy(asc(tables.projects.id)).get();
  if (conn === null || project === undefined) {
    conn?.close();
    throw new PbError('NOT_INITIALIZED', msg('{file} has no project; run "projectbrain init"', { file: join(root, DB_RELATIVE_PATH) }));
  }
  return contextFor(root, conn, project);
}

/**
 * Creates `.projectbrain/` (with a .gitignore that keeps it out of git) and the project row
 * if needed. In the repository it writes only `.projectbrain/`; a small record in the person's
 * own `~/.projectbrain/known/` says that the database was made here.
 */
export function createOrOpenProject(rootDir: string): { ctx: ProjectContext; created: boolean } {
  const root = resolve(rootDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new PbError('VALIDATION', msg('{dir} is not a directory', { dir: root }));
  }
  const pbDir = join(root, PB_DIR);
  const keepOutOfGit = () => {
    mkdirSync(pbDir, { recursive: true });
    const gitignore = join(pbDir, '.gitignore');
    if (!existsSync(gitignore)) {
      writeFileSync(gitignore, '# Created by ProjectBrain: this folder is a local database, keep it out of git.\n*\n');
    }
  };
  // A folder that already holds a database is not touched before that database is accepted.
  const existed = existsSync(join(pbDir, DB_FILE));
  if (!existed) keepOutOfGit();
  let created = false;
  const { conn, project } = createKnown(root, (c, mayCreate) => writeTransaction(c.db, (tx) => {
    const existing = tx.select().from(tables.projects).orderBy(asc(tables.projects.id)).get();
    if (existing !== undefined) return existing;
    if (!mayCreate) refuseForeign(root);
    created = true;
    const now = nowIso();
    const row = tx.insert(tables.projects).values({ name: basename(root), uid: newProjectUid(), createdAt: now }).returning().get();
    appendEvent(tx, row.id, { type: 'project.created', actor: 'cli:user', payload: { name: row.name } }, now);
    return row;
  }));
  if (existed) keepOutOfGit();
  return { ctx: contextFor(root, conn, project), created };
}
