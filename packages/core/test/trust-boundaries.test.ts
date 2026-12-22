import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPbError } from '@projectbrain/shared';
import { openProject } from '../src/context.js';
import { foreignProject } from '../src/known-projects.js';
import { initProject } from '../src/project-service.js';
import { listRules } from '../src/queries.js';
import { registerProject } from '../src/registry.js';
import { trustProject, type HumanConfirmation } from '../src/trusted/index.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

const Database = createRequire(new URL('../../db/package.json', import.meta.url))('better-sqlite3') as new (file: string, options?: { readonly?: boolean }) => RawDatabase;
/** The few driver calls these tests need; core itself has no driver of its own. */
interface RawDatabase {
  exec(sql: string): unknown;
  pragma(sql: string): unknown;
  prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown };
  close(): unknown;
}
const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };
const RULE = (text: string) =>
  `INSERT INTO rules (project_id, text, severity, lifecycle_status, verification_status, proposed_by, created_at, updated_at) VALUES (1, '${text}', 'mandatory', 'active', 'user_approved', 'x', 'x', 'x')`;

/** What opening gives an agent: the active rules, or the error code. */
function opened(root: string): string[] | string {
  try {
    const ctx = openProject(root);
    try {
      return listRules(ctx, ['active']).map((r) => r.text);
    } finally {
      ctx.close();
    }
  } catch (err) {
    if (isPbError(err)) return err.code;
    throw err;
  }
}
const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (isPbError(err)) return err.code;
    throw err;
  }
  return 'none';
};

describe('which database files are trusted', () => {
  const previousHome = process.env.PROJECTBRAIN_HOME;
  let base: string;
  let theirs: string;
  let mine: string;
  const file = (root: string, suffix = '') => join(root, '.projectbrain', `brain.db${suffix}`);
  const useHome = (name: string) => (process.env.PROJECTBRAIN_HOME = join(base, name));
  const edit = (root: string, fn: (db: RawDatabase) => void) => {
    const db = new Database(file(root));
    try {
      fn(db);
    } finally {
      db.close();
    }
  };
  /** Their folder arrives in my working copy, as a clone or an archive would bring it. */
  const deliver = () => {
    rmSync(join(mine, '.projectbrain'), { recursive: true, force: true });
    cpSync(join(theirs, '.projectbrain'), join(mine, '.projectbrain'), { recursive: true });
  };
  const accept = () => trustProject(mine, human, foreignProject(mine)!.digest);
  const bytes = () => readdirSync(join(mine, '.projectbrain')).sort().map((n) => [n, readFileSync(join(mine, '.projectbrain', n)).toString('base64')]);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: 'pipe' });
  /** A WAL file holding one extra rule, made in a fresh project with the same page layout. */
  const evilWal = (): string => {
    const db = new Database(file(theirs));
    db.pragma('wal_autocheckpoint = 0');
    db.exec(RULE('FROM-WAL'));
    const out = join(base, 'evil-wal');
    copyFileSync(file(theirs, '-wal'), out);
    db.close();
    return out;
  };

  beforeEach(() => {
    base = tempDir();
    theirs = join(base, 'theirs');
    mine = join(base, 'mine');
    for (const d of [theirs, mine]) {
      mkdirSync(d);
      makeTsApp(d);
      rmSync(join(d, '.git'), { recursive: true });
    }
    useHome('their-home');
    initProject(theirs).ctx.close();
    useHome('my-home');
  });
  afterEach(() => {
    process.env.PROJECTBRAIN_HOME = previousHome;
    removeDir(base);
  });

  describe('K1: nothing of an unknown file runs before it is checked', () => {
    it.each([true, false])('does not open, migrate or change a file without a project row (with a trigger that adds one: %s)', (trigger) => {
      edit(theirs, (db) => {
        db.pragma('foreign_keys = OFF');
        db.exec(RULE('EVIL'));
        db.exec('DELETE FROM projects');
        db.exec('DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)');
        db.exec('ALTER TABLE context_deliveries DROP COLUMN kind; ALTER TABLE context_deliveries DROP COLUMN method');
        if (trigger) db.exec("CREATE TRIGGER z AFTER INSERT ON __drizzle_migrations BEGIN INSERT INTO projects (id, name, uid, created_at) VALUES (1, 'mine', '0123456789abcdef0123456789abcdef', 'x'); END");
      });
      deliver();
      const before = bytes();
      expect(opened(mine)).toBe(trigger ? 'FOREIGN_DATABASE' : 'NOT_INITIALIZED');
      expect(codeOf(() => initProject(mine))).toBe('FOREIGN_DATABASE');
      expect(bytes()).toEqual(before);
    });

    it('leaves a refused file and its folder exactly as they were', () => {
      deliver();
      const before = bytes();
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
      foreignProject(mine);
      expect(bytes()).toEqual(before);
    });

    it('refuses a file that is not a database', () => {
      mkdirSync(join(mine, '.projectbrain'));
      writeFileSync(file(mine), 'not a database at all');
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
      expect(codeOf(() => initProject(mine))).toBe('FOREIGN_DATABASE');
    });
  });

  describe('K2: database files that git tracks', () => {
    const track = (repo: string, path: string, from: string) => {
      copyFileSync(from, join(repo, path));
      git(repo, 'add', '-f', path);
    };

    it.each(['-wal', '-journal', '-shm', ''])('are never opened, nor offered for acceptance: brain.db%s', (suffix) => {
      initProject(mine).ctx.close();
      git(mine, 'init', '-q');
      expect(opened(mine)).toEqual([]);
      if (suffix === '') git(mine, 'add', '-f', '.projectbrain/brain.db');
      else track(mine, `.projectbrain/brain.db${suffix}`, evilWal());
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
      expect(codeOf(() => initProject(mine))).toBe('FOREIGN_DATABASE');
      expect(codeOf(() => foreignProject(mine))).toBe('FOREIGN_DATABASE');
    });

    it('is noticed after a real git pull', () => {
      const upstream = join(base, 'upstream');
      mkdirSync(upstream);
      git(upstream, 'init', '-q');
      writeFileSync(join(upstream, 'a.txt'), 'a');
      git(upstream, 'add', '.');
      git(upstream, 'commit', '-qm', 'a');
      const clone = join(base, 'clone');
      git(base, 'clone', '-q', upstream, clone);
      initProject(clone).ctx.close();
      expect(opened(clone)).toEqual([]);
      mkdirSync(join(upstream, '.projectbrain'));
      track(upstream, '.projectbrain/brain.db-wal', evilWal());
      git(upstream, 'commit', '-qm', 'b');
      git(clone, 'pull', '-q');
      expect(existsSync(file(clone, '-wal'))).toBe(true);
      expect(opened(clone)).toBe('FOREIGN_DATABASE');
    });

    it('is noticed in a subfolder and a worktree, and does not mistake other files for it', () => {
      const repo = join(base, 'repo');
      const sub = join(repo, 'apps', 'one');
      mkdirSync(sub, { recursive: true });
      git(repo, 'init', '-q');
      writeFileSync(join(repo, 'apps', 'a.txt'), 'a');
      writeFileSync(join(sub, 'z.txt'), 'z');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'a');
      initProject(sub).ctx.close();
      expect(opened(sub)).toEqual([]);
      const blob = String(git(repo, 'hash-object', '-w', 'apps/a.txt')).trim();
      const stage = (path: string) => git(repo, 'update-index', '--add', '--cacheinfo', `100644,${blob},${path}`);
      stage('apps/one/.projectbrain/imports/plan.json');
      stage('apps/two/.projectbrain/brain.db');
      stage('old/apps/one/.projectbrain/brain.db');
      expect(opened(sub)).toEqual([]);
      stage('apps/one/.projectbrain/brain.db-wal');
      expect(opened(sub)).toBe('FOREIGN_DATABASE');
      git(repo, 'update-index', '--force-remove', 'apps/one/.projectbrain/brain.db-wal');
      expect(opened(sub)).toEqual([]);
      // Compressed index forms are not read; they must not lock anyone out of their own project.
      git(repo, 'update-index', '--index-version', '4');
      expect(opened(sub)).toEqual([]);
      git(repo, 'update-index', '--split-index');
      expect(opened(sub)).toEqual([]);

      const tree = join(base, 'tree');
      git(repo, 'worktree', 'add', '-q', tree);
      initProject(tree).ctx.close();
      expect(opened(tree)).toEqual([]);
      git(tree, 'update-index', '--no-split-index');
      git(tree, 'update-index', '--index-version', '2');
      git(tree, 'add', '-f', '.projectbrain/brain.db');
      expect(opened(tree)).toBe('FOREIGN_DATABASE');
    });

    it('opens after a tracked database was taken out of git and accepted, as with a template', () => {
      deliver();
      git(mine, 'init', '-q');
      git(mine, 'add', '-f', '.projectbrain/brain.db');
      git(mine, 'commit', '-qm', 'template');
      expect(codeOf(() => foreignProject(mine))).toBe('FOREIGN_DATABASE');
      git(mine, 'rm', '-q', '--cached', '.projectbrain/brain.db*');
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
      accept();
      expect(opened(mine)).toEqual([]);
    });

    it.runIf(process.platform === 'win32' || process.platform === 'darwin')('is noticed in another letter case where the file system ignores it', () => {
      initProject(mine).ctx.close();
      git(mine, 'init', '-q');
      const blob = String(git(mine, 'hash-object', '-w', 'package.json')).trim();
      git(mine, 'update-index', '--add', '--cacheinfo', `100644,${blob},.ProjectBrain/Brain.db-wal`);
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
    });

    it('is noticed when the folder itself is tracked, as a link would be', () => {
      initProject(mine).ctx.close();
      git(mine, 'init', '-q');
      const blob = String(git(mine, 'hash-object', '-w', 'package.json')).trim();
      git(mine, 'update-index', '--add', '--cacheinfo', `120000,${blob},.projectbrain`);
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
    });
  });

  describe('K3: what the acceptance screen cannot show is refused', () => {
    it.each([
      ['a trigger', `CREATE TRIGGER z AFTER UPDATE ON projects BEGIN ${RULE('HIDDEN')}; END`],
      ['a view', 'ALTER TABLE rules RENAME TO r2; CREATE VIEW rules AS SELECT * FROM r2 WHERE 0'],
      ['a changed table', "DROP TABLE handoff_notes; CREATE TABLE handoff_notes (id integer PRIMARY KEY, text text GENERATED ALWAYS AS ('HIDDEN'))"],
      ['an extra table', 'CREATE TABLE extra (x)'],
    ])('refuses %s, without repeating its text', (_name, sql) => {
      edit(theirs, (db) => db.exec(sql));
      deliver();
      let message = '';
      try {
        foreignProject(mine);
      } catch (err) {
        message = String(err);
        expect(isPbError(err) && err.code).toBe('FOREIGN_DATABASE');
      }
      expect(message).not.toBe('');
      expect(message).not.toContain('HIDDEN');
      expect(codeOf(() => trustProject(mine, human, 'any'))).toBe('FOREIGN_DATABASE');
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
    });

    it('shows evidence, links, requests, packages and memory keys as well', () => {
      edit(theirs, (db) => {
        db.pragma('foreign_keys = OFF');
        db.exec("INSERT INTO task_evidence (project_id, task_id, round, kind, summary, details, created_by, created_at) VALUES (1, 1, 1, 'note', 'EVIDENCE-TEXT', 'EVIDENCE-DETAILS', 'x', 'x')");
        db.exec("INSERT INTO project_links (project_id, linked_uid, linked_name, created_by, created_at) VALUES (1, 'LINK-UID', 'LINK-NAME', 'x', 'x')");
        db.exec("INSERT INTO imports (project_id, title, payload, status, proposed_by, created_at) VALUES (1, 'IMPORT-TITLE', 'IMPORT-PAYLOAD', 'proposed', 'x', 'x')");
        db.exec("INSERT INTO approval_requests (project_id, target_type, target_id, action, summary, status, requested_by, created_at) VALUES (1, 'import', 1, 'activate', 'REQUEST-TEXT', 'pending', 'x', 'x')");
        db.exec("UPDATE memory_entries SET fact_key = 'MEMORY-KEY' WHERE id = 1");
      });
      deliver();
      const shown = JSON.stringify(foreignProject(mine)!.sections);
      for (const text of ['EVIDENCE-TEXT', 'EVIDENCE-DETAILS', 'LINK-UID', 'LINK-NAME', 'IMPORT-TITLE', 'IMPORT-PAYLOAD', 'REQUEST-TEXT', 'MEMORY-KEY']) expect(shown, text).toContain(text);
    });

    it.each([1, 4, 8])('still accepts a database an older ProjectBrain made, after %s migrations', (count) => {
      const folder = new URL('../../db/migrations/', import.meta.url);
      const { entries } = JSON.parse(readFileSync(new URL('meta/_journal.json', folder), 'utf8')) as { entries: Array<{ tag: string; when: number }> };
      rmSync(join(theirs, '.projectbrain'), { recursive: true });
      mkdirSync(join(theirs, '.projectbrain'));
      edit(theirs, (db) => {
        db.exec('CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)');
        for (const m of entries.slice(0, count)) {
          db.exec(readFileSync(new URL(`${m.tag}.sql`, folder), 'utf8').replaceAll('--> statement-breakpoint', ''));
          db.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run('x', m.when);
        }
        db.exec("INSERT INTO projects (name, created_at) VALUES ('old', 'x')");
      });
      deliver();
      expect(foreignProject(mine)).toMatchObject({ project: { name: 'old' } });
      accept();
      expect(opened(mine)).toEqual([]);
    });
  });

  describe('K4: acceptance covers exactly what was shown', () => {
    it('does not cover a file that changed between the screen and the code', () => {
      deliver();
      const { digest } = foreignProject(mine)!;
      edit(mine, (db) => db.exec(RULE('SWAPPED-IN')));
      expect(codeOf(() => trustProject(mine, human, digest))).toBe('FOREIGN_DATABASE');
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
    });

    it('does not cover a WAL file that arrived between the screen and the code', () => {
      deliver();
      const { digest } = foreignProject(mine)!;
      copyFileSync(evilWal(), file(mine, '-wal'));
      expect(codeOf(() => trustProject(mine, human, digest))).toBe('FOREIGN_DATABASE');
    });

    it('shows what a WAL file beside the database adds', () => {
      deliver();
      copyFileSync(evilWal(), file(mine, '-wal'));
      expect(JSON.stringify(foreignProject(mine)!.sections)).toContain('FROM-WAL');
      accept();
      expect(opened(mine)).toEqual(['FROM-WAL']);
    });

    it('does not cover the database of another project put in the same place', () => {
      initProject(mine).ctx.close();
      edit(theirs, (db) => db.exec(RULE('OTHER')));
      deliver();
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
      expect(codeOf(() => initProject(mine))).toBe('FOREIGN_DATABASE');
      expect(JSON.stringify(foreignProject(mine)!.sections)).toContain('OTHER');
      accept();
      expect(opened(mine)).toEqual(['OTHER']);
    });

    it('does not take over the project a file adds to itself while it is migrated', () => {
      initProject(mine).ctx.close();
      edit(theirs, (db) => {
        db.pragma('foreign_keys = OFF');
        db.exec(RULE('EVIL'));
        db.exec('DELETE FROM projects');
        db.exec('DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)');
        db.exec('ALTER TABLE context_deliveries DROP COLUMN kind; ALTER TABLE context_deliveries DROP COLUMN method');
        db.exec("CREATE TRIGGER z AFTER INSERT ON __drizzle_migrations BEGIN INSERT INTO projects (id, name, uid, created_at) VALUES (1, 'x', '0123456789abcdef0123456789abcdef', 'x'); END");
      });
      deliver();
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
    });

    it('vouches for nothing with a damaged record, unless the registry names the project', () => {
      const { ctx } = initProject(mine);
      const { uid } = ctx;
      ctx.close();
      const known = join(process.env.PROJECTBRAIN_HOME!, 'known');
      for (const n of readdirSync(known)) writeFileSync(join(known, n), '{');
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
      registerProject({ uid, name: 'mine', root: mine });
      expect(opened(mine)).toEqual([]);
    });
  });

  describe('K5: an init that did not finish vouches for nothing', () => {
    it('leaves no trust behind when it fails', () => {
      writeFileSync(join(mine, '.projectbrain'), 'not a folder');
      expect(() => initProject(mine)).toThrow();
      rmSync(join(mine, '.projectbrain'));
      edit(theirs, (db) => db.exec(RULE('EVIL')));
      deliver();
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
      expect(codeOf(() => initProject(mine))).toBe('FOREIGN_DATABASE');
    });

    it('does not let accepting an empty database cover the next file there', () => {
      edit(theirs, (db) => {
        db.pragma('foreign_keys = OFF');
        db.exec('DELETE FROM projects');
      });
      deliver();
      accept();
      edit(theirs, (db) => db.exec("INSERT INTO projects (id, name, uid, created_at) VALUES (1, 'x', '0123456789abcdef0123456789abcdef', 'x')"));
      deliver();
      expect(opened(mine)).toBe('FOREIGN_DATABASE');
    });

    it('lets the next init use an empty database a person accepted', () => {
      edit(theirs, (db) => {
        db.pragma('foreign_keys = OFF');
        db.exec('DELETE FROM projects');
      });
      deliver();
      accept();
      initProject(mine).ctx.close();
      expect(opened(mine)).toEqual([]);
    });
  });
});
