import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { cleanText, PbError, msg } from '@projectbrain/shared';
import { z } from 'zod';
import { DB_FILE, findProjectRoot, PB_DIR } from './context.js';
import { nowIso } from './util.js';

/**
 * The local project registry: a list of the ProjectBrain projects on this machine, so that
 * `--project`, `projects` and the dashboard can find them. It stores only uid, name and root,
 * never project data, and it never leaves the machine.
 */

export const REGISTRY_FILE = 'projects.json';

/** `~/.projectbrain`, or the folder named by PROJECTBRAIN_HOME. */
export function projectbrainHome(env: NodeJS.ProcessEnv = process.env): string {
  const h = env.PROJECTBRAIN_HOME;
  return h !== undefined && h.trim() !== '' ? resolve(h) : join(homedir(), '.projectbrain');
}

/** The folder PROJECTBRAIN_HOME names, or undefined when the default is used. */
export const customHome = (env: NodeJS.ProcessEnv = process.env): string | undefined => ((env.PROJECTBRAIN_HOME ?? '').trim() === '' ? undefined : projectbrainHome(env));

export const registryPath = (home = projectbrainHome()): string => join(home, REGISTRY_FILE);

const UID = /^[0-9a-f]{32}$/;

const RegisteredProjectSchema = z
  .object({
    uid: z.string().regex(UID),
    name: z.string().min(1).max(200),
    root: z.string().min(1),
    registeredAt: z.string(),
    lastSeenAt: z.string(),
  })
  .strict();

const RegistryFileSchema = z
  .object({
    format: z.literal('projectbrain-registry'),
    version: z.literal(1),
    projects: z.array(RegisteredProjectSchema),
  })
  .strict();

export type RegisteredProject = z.infer<typeof RegisteredProjectSchema>;

export interface ListedProject extends RegisteredProject {
  /** What the dashboard calls the project: the name a person gave it, else `name`. */
  title: string;
  /** The root still holds a ProjectBrain database. */
  available: boolean;
}

/** Compares paths the way the file system does: case-insensitive on Windows and macOS. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const r = resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' || process.platform === 'darwin' ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

/** Reads the registry; a missing file is an empty registry, an invalid one is an error. */
export function readRegistry(home = projectbrainHome()): RegisteredProject[] {
  const file = registryPath(home);
  if (!existsSync(file)) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new PbError('REGISTRY_INVALID', msg('{file} is not valid JSON ({reason}); fix or delete it. It was not changed.', { file, reason: err instanceof Error ? err.message : String(err) }));
  }
  const parsed = RegistryFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new PbError('REGISTRY_INVALID', msg('{file} is not a ProjectBrain registry ({reason}); fix or delete it. It was not changed.', { file, reason: parsed.error.issues[0]?.message ?? 'invalid' }));
  }
  return parsed.data.projects;
}

/** How long a writer waits for another one, and when a lock counts as left behind by a crash. */
export const REGISTRY_LOCK_WAIT_MS = 5_000;
export const REGISTRY_LOCK_STALE_MS = 30_000;

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Runs a read-modify-write of the registry while holding `projects.json.lock`, so two commands
 * that register projects at the same time do not lose each other's entry. The lock is a file
 * created exclusively; one whose process is gone, or older than REGISTRY_LOCK_STALE_MS, is treated
 * as left by a crash and removed.
 */
export function withRegistryLock<T>(home: string, fn: () => T, opts: { waitMs?: number; staleMs?: number } = {}): T {
  return withFileLock(registryPath(home), fn, opts);
}

/** Names a process on this computer; another system that shares the folder says something else. */
const HOLDER = `${process.pid} ${hostname()} ${process.platform}`;

/** Whether the process that made this lock is gone, or the lock is so old that it does not matter. */
function isLeftBehind(lock: string, staleMs: number): boolean {
  const age = Date.now() - statSync(lock).mtimeMs;
  if (age > staleMs) return true;
  const [pid, ...where] = readFileSync(lock, 'utf8').trim().split(' ');
  // Its process writes the name right after making the file.
  if (!pid) return age > 5_000;
  // A process of another computer, or one an older version wrote down, may still be there.
  if (!/^[1-9]\d*$/.test(pid) || where.join(' ') !== HOLDER.split(' ').slice(1).join(' ')) return false;
  try {
    process.kill(Number(pid), 0); // Only asks whether it exists.
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Removes a lock left behind. One process at a time looks and deletes, so that nobody deletes a new lock. */
function clearLeftBehind(lock: string, staleMs: number): void {
  const guard = `${lock}.clear`;
  try {
    closeSync(openSync(guard, 'wx'));
  } catch {
    // Someone else is at it; if that one was killed too, the next attempt goes on.
    if (Date.now() - (statSync(guard, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 5_000) rmSync(guard, { force: true });
    return;
  }
  try {
    if (isLeftBehind(lock, staleMs)) unlinkSync(lock);
  } finally {
    rmSync(guard, { force: true });
  }
}

/** Holds `<file>.lock` (created exclusively) while `fn` runs; see withRegistryLock. */
export function withFileLock<T>(file: string, fn: () => T, opts: { waitMs?: number; staleMs?: number } = {}): T {
  mkdirSync(dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const deadline = Date.now() + (opts.waitMs ?? REGISTRY_LOCK_WAIT_MS);
  let fd: number | null = null;
  for (let attempt = 0; fd === null; attempt++) {
    try {
      fd = openSync(lock, 'wx');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Windows answers EPERM while another process is deleting the lock file: that is busy too.
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw err;
      if (code === 'EEXIST') {
        try {
          if (isLeftBehind(lock, opts.staleMs ?? REGISTRY_LOCK_STALE_MS)) clearLeftBehind(lock, opts.staleMs ?? REGISTRY_LOCK_STALE_MS);
        } catch {
          continue; // released meanwhile
        }
      }
      if (Date.now() > deadline) {
        throw new PbError('REGISTRY_BUSY', msg('{file} is held by another ProjectBrain command; try again. If no other command runs, delete the lock file.', { file: lock }));
      }
      sleep(Math.min(5 + attempt * 5, 50));
    }
  }
  try {
    writeSync(fd, `${HOLDER}\n`);
    return fn();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(lock);
    } catch {
      /* already gone */
    }
  }
}

function writeRegistry(projects: RegisteredProject[], home: string): void {
  const sorted = [...projects].sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
  replaceFile(registryPath(home), `${JSON.stringify({ format: 'projectbrain-registry', version: 1, projects: sorted }, null, 2)}\n`);
}

/** Replaces the file atomically. Windows refuses a rename while a reader has the file open, so it retries briefly. */
export function replaceFile(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content);
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') || attempt >= 20) {
        try {
          unlinkSync(tmp);
        } catch {
          /* ignore */
        }
        throw err;
      }
      sleep(10 + attempt * 10);
    }
  }
}

/** Adds or updates a project, matched by uid or by root (a moved or re-created project). */
export function registerProject(project: { uid: string; name: string; root: string }, home = projectbrainHome()): RegisteredProject {
  return withRegistryLock(home, () => {
  const current = readRegistry(home);
  const now = nowIso();
  const previous = current.find((p) => p.uid === project.uid) ?? current.find((p) => samePath(p.root, project.root));
  const entry: RegisteredProject = {
    uid: project.uid,
    name: project.name,
    root: resolve(project.root),
    registeredAt: previous?.registeredAt ?? now,
    lastSeenAt: now,
  };
  writeRegistry([...current.filter((p) => p.uid !== project.uid && !samePath(p.root, project.root)), entry], home);
  return entry;
  });
}

const hasDatabase = (root: string) => existsSync(join(root, PB_DIR, DB_FILE));

export function listRegisteredProjects(home = projectbrainHome()): ListedProject[] {
  const titles = titlesOrNone(home);
  return readRegistry(home).map((p) => ({ ...p, title: titles[p.uid] ?? p.name, available: hasDatabase(p.root) }));
}

/**
 * Names people gave their projects, by uid, in a file of their own: the name in the registry is
 * the folder's, which agents pass in tool calls and older versions rely on, so it stays as it is.
 */
export const TITLES_FILE = 'names.json';
export const titlesPath = (home = projectbrainHome()): string => join(home, TITLES_FILE);
export const MAX_TITLE = 60;

const TitleSchema = z.string().min(1).max(MAX_TITLE);
const TitlesFileSchema = z.object({ format: z.literal('projectbrain-names'), version: z.literal(1), names: z.record(z.string().regex(UID), TitleSchema) }).strict();

function readTitles(home: string): Record<string, string> {
  const file = titlesPath(home);
  if (!existsSync(file)) return {};
  let reason: string;
  try {
    const parsed = TitlesFileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (parsed.success) return parsed.data.names;
    reason = parsed.error.issues[0]?.message ?? 'invalid';
  } catch (err) {
    reason = err instanceof Error ? err.message : String(err);
  }
  throw new PbError('VALIDATION', msg('{file} does not hold project names ({reason}); fix or delete it. It was not changed.', { file, reason }));
}

/** A broken file must not hide the projects: they show under their own names. */
function titlesOrNone(home: string): Record<string, string> {
  try {
    return readTitles(home);
  } catch {
    return {};
  }
}

/** Sets the name the dashboard shows for a project; null or a blank one goes back to its own name. */
export function setProjectTitle(uid: string, title: string | null, home = projectbrainHome()): ListedProject {
  const wanted = cleanText(title ?? '').replace(/\s+/g, ' ').trim();
  if (wanted.length > MAX_TITLE) throw new PbError('VALIDATION', msg('the name is too long; at most {max} characters', { max: MAX_TITLE }));
  const entry = listRegisteredProjects(home).find((p) => p.uid === uid);
  if (entry === undefined) throw new PbError('NOT_FOUND', msg('no registered project has the uid {uid}', { uid }));
  const file = titlesPath(home);
  withFileLock(file, () => {
    const names = { ...readTitles(home) };
    if (wanted === '' || wanted === entry.name) delete names[uid];
    else names[uid] = wanted;
    replaceFile(file, `${JSON.stringify({ format: 'projectbrain-names', version: 1, names }, null, 2)}\n`);
  });
  return { ...entry, title: wanted === '' ? entry.name : wanted };
}

/**
 * Finds a project by registered name (case-insensitive), the name a person gave it, uid, uid
 * prefix (6+ characters) or path. Returns the project root. An ambiguous name is an error that lists the candidates.
 */
export function resolveProjectRef(ref: string, cwd: string, home = projectbrainHome()): { root: string; entry: RegisteredProject | null } {
  const wanted = ref.trim();
  if (wanted === '') throw new PbError('VALIDATION', msg('the project reference is empty'));
  const projects = readRegistry(home);
  const lower = wanted.toLowerCase();

  const byUid = projects.filter((p) => p.uid === lower || (lower.length >= 6 && /^[0-9a-f]+$/.test(lower) && p.uid.startsWith(lower)));
  if (byUid.length === 1) return { root: byUid[0]!.root, entry: byUid[0]! };

  // A given name never takes the place of a project that is really called so.
  const ownName = projects.filter((p) => p.name.toLowerCase() === lower);
  const titles = titlesOrNone(home);
  const byName = ownName.length > 0 ? ownName : projects.filter((p) => titles[p.uid]?.toLowerCase() === lower);
  if (byName.length === 1) return { root: byName[0]!.root, entry: byName[0]! };
  if (byName.length > 1) {
    throw new PbError(
      'VALIDATION',
      msg('more than one project is named "{name}": {list}. Use the path or the uid instead.', { name: wanted, list: byName.map((p) => `${p.root} (uid ${p.uid.slice(0, 8)})`).join(', ') }),
      { candidates: byName.map((p) => ({ uid: p.uid, root: p.root })) },
    );
  }

  const asPath = resolve(cwd, wanted);
  if (existsSync(asPath) && statSync(asPath).isDirectory()) {
    const root = findProjectRoot(asPath);
    if (root !== null) return { root, entry: projects.find((p) => samePath(p.root, root)) ?? null };
  }

  const known = projects.map((p) => p.name).join(', ');
  throw new PbError('NOT_FOUND', known
      ? msg('no ProjectBrain project matches "{name}"; registered projects: {list}', { name: wanted, list: known })
      : msg('no ProjectBrain project matches "{name}"; no projects are registered yet (run "projectbrain init" in a repository)', { name: wanted }));
}

/** Removes a project from the registry. Its database is not touched. */
export function forgetProject(ref: string, cwd: string, home = projectbrainHome()): RegisteredProject {
  const { root, entry } = resolveProjectRef(ref, cwd, home);
  if (entry === null) throw new PbError('NOT_FOUND', msg('{dir} is not in the registry', { dir: root }));
  withRegistryLock(home, () => writeRegistry(readRegistry(home).filter((p) => p.uid !== entry.uid), home));
  return entry;
}
