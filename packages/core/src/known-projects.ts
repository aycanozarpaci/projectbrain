import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BACKUP_FILE, foldIntoOneFile, openDatabase, peekDatabase, type Connection, type DatabasePeek } from '@projectbrain/db';
import { msg, PbError } from '@projectbrain/shared';
import { z } from 'zod';
import { DB_FILE, DB_RELATIVE_PATH, PB_DIR } from './context.js';
import { databaseIsTracked } from './git-tracked.js';
import { projectbrainHome, readRegistry, replaceFile, samePath, withFileLock } from './registry.js';
import { nowIso, sha256 } from './util.js';

/**
 * Which databases a person here made or accepted. A repository can carry a `.projectbrain/` folder
 * someone else made, whose "approved" rules would reach agents as binding. So `init` and accepting
 * (`trustProject` in core/trusted) write down the project's uid for the folder, once, and a
 * database is opened only where that fits. This keeps out what arrives with a clone or an archive;
 * it is no protection against a program that writes to the database itself (PROJECT_SPEC "Threat model").
 */
const fileOf = (root: string, suffix = '') => join(root, PB_DIR, `${DB_FILE}${suffix}`);

/** Null while the accepted database holds no project. */
const RecordSchema = z.object({ root: z.string(), uid: z.string().nullable() });

/** The folder as the file system names it, so two spellings of one path are the same project. */
function canonicalRoot(root: string): string {
  let path = resolve(root);
  try {
    path = realpathSync.native(path);
  } catch {
    // Not resolvable (some network drives): the plain path is used on every call alike.
  }
  return process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path;
}

const recordFile = (root: string) => join(projectbrainHome(), 'known', `${sha256(canonicalRoot(root)).slice(0, 40)}.json`);

/** The uid this folder's database has to have; undefined when nobody here made or accepted one. */
function knownUid(root: string): string | null | undefined {
  try {
    return RecordSchema.parse(JSON.parse(readFileSync(recordFile(root), 'utf8'))).uid;
  } catch {
    // None, or not readable: that vouches for nothing.
  }
  try {
    // Projects registered before these records existed.
    return readRegistry().find((p) => samePath(p.root, root))?.uid;
  } catch {
    return undefined;
  }
}

const remember = (root: string, uid: string | null) => replaceFile(recordFile(root), `${JSON.stringify({ root: resolve(root), uid, at: nowIso() })}\n`);

/** Held while a database is made, accepted or migrated. Everyday reads and writes rely on SQLite's own locks. */
function locked<T>(root: string, fn: () => T): T {
  const dir = join(projectbrainHome(), 'known');
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw new PbError('VALIDATION', msg('{dir} cannot be written ({reason}); ProjectBrain keeps there which projects are yours', { dir, reason: err instanceof Error ? err.message : String(err) }));
  }
  return withFileLock(recordFile(root), fn, { waitMs: 25_000 });
}

type Reason = 'foreign' | 'changed' | 'tracked' | 'layout';

function refuse(root: string, reason: Reason): never {
  const file = join(root, DB_RELATIVE_PATH);
  const text = {
    foreign: msg('{file} was not created in this folder on this computer, so its rules and decisions may be someone else\'s. It was not opened. If you moved or copied the project yourself, or trust where it came from, accept it in a terminal with "projectbrain projects add"; otherwise delete that file.', { file }),
    changed: msg('{file} changed while it was shown to you, so it was not accepted. Run the command again to see what it holds now.', { file }),
    tracked: msg('git tracks {file} or a file that belongs to it, so a "git pull" could change its rules and decisions without asking you. It was not opened. To use it, take it out of git in that folder (git rm --cached ".projectbrain/brain.db*") and then run "projectbrain projects add"; otherwise delete those files.', { file }),
    layout: msg('{file} is not a database ProjectBrain made: it is damaged, or it holds triggers, views, indexes or other parts that could make it say something else than you were shown. It was not opened and cannot be accepted; delete it.', { file }),
  }[reason];
  throw new PbError('FOREIGN_DATABASE', text, { file });
}

function refuseTracked(root: string): void {
  if (databaseIsTracked(join(root, PB_DIR))) refuse(root, 'tracked');
}

/** Undefined when the file holds no project, null when an older ProjectBrain gave it no uid yet. */
function projectUid(sqlite: Connection['sqlite']): string | null | undefined {
  const has = (sql: string) => sqlite.prepare(sql).get() !== undefined;
  if (!has("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projects'")) return undefined;
  if (!has("SELECT 1 FROM pragma_table_info('projects') WHERE name = 'uid'")) return has('SELECT 1 FROM projects') ? null : undefined;
  return sqlite.prepare('SELECT uid FROM projects ORDER BY id LIMIT 1').pluck().get() as string | null | undefined;
}

/** Opens the file; its uid is compared on the same connection, before migrations or anything else runs. */
function open(root: string, uid: string | null, lock = (run: () => void) => locked(root, run)): Connection {
  return openDatabase(fileOf(root), {
    check: (sqlite) => {
      const found = projectUid(sqlite);
      if (found !== undefined && found !== uid) refuse(root, 'foreign');
    },
    migrating: lock,
  });
}

/** Opens a found project, or throws FOREIGN_DATABASE. Null when an unknown file holds no project: it is left alone. */
export function openKnown(root: string): Connection | null {
  refuseTracked(root);
  let uid = knownUid(root);
  // An init that is just making this database holds the lock until it is known.
  if (uid === undefined) uid = existsSync(`${recordFile(root)}.lock`) ? locked(root, () => knownUid(root)) : knownUid(root);
  if (uid === undefined) return inspect(root).project === null ? null : refuse(root, 'foreign');
  const conn = open(root, uid);
  // Older projects get their uid while they are opened; a registered one is taken over.
  const now = projectUid(conn.sqlite);
  if (uid !== null && now !== undefined && now !== uid) {
    conn.close();
    return refuse(root, 'foreign');
  }
  if (now !== undefined && (now !== uid || !existsSync(recordFile(root)))) {
    try {
      remember(root, now);
    } catch {
      // A home that cannot be written (an agent's sandbox) must not stop a known project; the next opening tries again.
    }
  }
  return conn;
}

/** For `init`: opens the known database, or creates one, and lets `ensureProject` find or make the project row. */
export function createKnown<T extends { uid: string | null }>(root: string, ensureProject: (conn: Connection, mayCreate: boolean) => T): { conn: Connection; project: T } {
  refuseTracked(root);
  return locked(root, () => {
    const existed = existsSync(fileOf(root));
    let uid = existed ? knownUid(root) : null;
    // An init that was stopped before it made the project leaves a database without any content: go on with that one.
    if (uid === undefined && isBlank(inspect(root))) uid = null;
    if (uid === undefined) return refuse(root, 'foreign');
    const conn = existed ? open(root, uid, (run) => run()) : openDatabase(fileOf(root));
    try {
      const project = ensureProject(conn, uid === null);
      if (project.uid !== uid) remember(root, project.uid);
      return { conn, project };
    } catch (err) {
      conn.close();
      throw err;
    }
  });
}

/**
 * Moves this folder's database into a new folder next to it, so the next `init` starts empty.
 * Returns that folder. Nothing is deleted. Only core/trusted calls this.
 */
export function setAsideDatabase(root: string, now = new Date()): string {
  refuseTracked(root);
  return locked(root, () => {
    const inUse = () => new PbError('VALIDATION', msg('{file} is in use, so it was not moved. Close the ProjectBrain dashboard and the agent sessions of this project, then try again.', { file: fileOf(root) }));
    const uid = knownUid(root);
    if (uid === undefined) return refuse(root, 'foreign');
    const conn = open(root, uid, (run) => run());
    let whole: boolean;
    try {
      whole = foldIntoOneFile(conn);
    } finally {
      conn.close();
    }
    if (!whole) throw inUse();
    const pad = (n: number) => String(n).padStart(2, '0');
    const name = `backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    let dir = join(root, PB_DIR, name);
    for (let n = 2; existsSync(dir); n += 1) dir = join(root, PB_DIR, `${name}-${n}`);
    mkdirSync(dir);
    try {
      renameSync(fileOf(root), join(dir, DB_FILE));
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      if (/^(EBUSY|EPERM|EACCES)$/.test((err as { code?: string }).code ?? '')) throw inUse();
      throw err;
    }
    // The copy from before the last upgrade belongs to the same data.
    const earlier = join(root, PB_DIR, BACKUP_FILE);
    if (existsSync(earlier)) renameSync(earlier, join(dir, BACKUP_FILE));
    return dir;
  });
}

export const refuseForeign = (root: string): never => refuse(root, 'foreign');

export interface ForeignProject extends DatabasePeek {
  root: string;
  file: string;
  /** What `trustProject` needs back: accepting covers exactly the content shown here. */
  digest: string;
}

/** Reads the files into a private copy and looks at that: the original is neither changed nor able to change meanwhile. */
function inspect(root: string): ForeignProject {
  refuseTracked(root);
  // Behind a link SQLite uses a WAL file next to the target, not the one shown here.
  if (!lstatSync(fileOf(root)).isFile() || (statSync(fileOf(root, '-journal'), { throwIfNoEntry: false })?.size ?? 0) > 0) refuse(root, 'layout');
  const parts = ['', '-wal'].filter((x) => existsSync(fileOf(root, x))).map((suffix) => ({ suffix, bytes: readFileSync(fileOf(root, suffix)) }));
  const dir = mkdtempSync(join(tmpdir(), 'projectbrain-check-'));
  let peek: DatabasePeek | null = null;
  try {
    for (const p of parts) writeFileSync(join(dir, `${DB_FILE}${p.suffix}`), p.bytes, { mode: 0o600 });
    peek = peekDatabase(join(dir, DB_FILE));
  } catch {
    // Not a database.
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  return { root: resolve(root), file: fileOf(root), digest: sha256(parts.map((p) => `${p.suffix}:${sha256(p.bytes)}`).join()), ...(peek ?? refuse(root, 'layout')) };
}

const isBlank = (peek: DatabasePeek) => peek.project === null && peek.sections.every((s) => s.rows.length === 0) && peek.otherTexts.length === 0;

/** What a database not known here holds, for the person who decides about it; null when it is known or absent. */
export function foreignProject(root: string): ForeignProject | null {
  if (!existsSync(fileOf(root))) return null;
  try {
    const known = openKnown(root);
    known?.close();
    if (known !== null) return null;
  } catch (err) {
    if (!(err instanceof PbError) || err.code !== 'FOREIGN_DATABASE') throw err;
  }
  const found = inspect(root);
  return isBlank(found) ? null : found;
}

/** Remembers a database as accepted if it still holds what the person was shown. Only core/trusted calls this. */
export function acceptDatabase(root: string, shownDigest: string): void {
  locked(root, () => {
    const { digest, project } = inspect(root);
    if (digest !== shownDigest) refuse(root, 'changed');
    remember(root, project?.uid ?? null);
  });
}
