import { cpSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPbError } from '@projectbrain/shared';
import { getBriefContext } from '../src/context-engine.js';
import { openProject } from '../src/context.js';
import { foreignProject } from '../src/known-projects.js';
import { addHandoff } from '../src/handoff.js';
import { proposeDecision, proposeMemory, proposeRule } from '../src/proposals.js';
import { addQuestion } from '../src/questions.js';
import { addTask } from '../src/tasks.js';
import { initProject } from '../src/project-service.js';
import { trustProject, type HumanConfirmation } from '../src/trusted/index.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

const Database = createRequire(new URL('../../db/package.json', import.meta.url))('better-sqlite3') as new (file: string) => RawDatabase;
interface RawDatabase {
  exec(sql: string): unknown;
  pragma(sql: string): unknown;
  unsafeMode(on: boolean): unknown;
  prepare(sql: string): { get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[]; run(...args: unknown[]): unknown };
  close(): unknown;
}
const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };
const RULE = (text: string) =>
  `INSERT INTO rules (project_id, text, severity, lifecycle_status, verification_status, proposed_by, created_at, updated_at) VALUES (1, '${text}', 'mandatory', 'active', 'user_approved', 'x', 'x', 'x')`;

describe('a database says to agents exactly what a person accepted', () => {
  const previousHome = process.env.PROJECTBRAIN_HOME;
  let base: string;
  let theirs: string;
  let mine: string;
  const file = (root: string, suffix = '') => join(root, '.projectbrain', `brain.db${suffix}`);
  const edit = (root: string, fn: (db: RawDatabase) => void) => {
    const db = new Database(file(root));
    try {
      db.unsafeMode(true);
      fn(db);
    } finally {
      db.close();
    }
  };
  /** What an agent's session starts with, or the error code. */
  const brief = (root: string): string => {
    try {
      const ctx = openProject(root);
      try {
        return getBriefContext(ctx);
      } finally {
        ctx.close();
      }
    } catch (err) {
      if (isPbError(err)) return err.code;
      throw err;
    }
  };
  const codeOf = (fn: () => unknown): string => {
    try {
      fn();
    } catch (err) {
      if (isPbError(err)) return err.code;
      throw err;
    }
    return 'none';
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
    process.env.PROJECTBRAIN_HOME = join(base, 'their-home');
    initProject(theirs).ctx.close();
    process.env.PROJECTBRAIN_HOME = join(base, 'my-home');
  });
  afterEach(() => {
    process.env.PROJECTBRAIN_HOME = previousHome;
    removeDir(base);
  });

  describe('the acceptance screen reads the same content as the queries', () => {
    const deliver = () => cpSync(join(theirs, '.projectbrain'), join(mine, '.projectbrain'), { recursive: true });
    const openTheirs = (fn: (ctx: ReturnType<typeof openProject>) => void) => {
      const home = process.env.PROJECTBRAIN_HOME;
      process.env.PROJECTBRAIN_HOME = join(base, 'their-home');
      const ctx = openProject(theirs);
      try {
        fn(ctx);
      } finally {
        ctx.close();
        process.env.PROJECTBRAIN_HOME = home;
      }
    };
    /** Runs `sql` while an index is out of the schema, so the index keeps its old rows; then puts it back as `name`. */
    const behindIndex = (index: string, sql: string, name = index) => {
      let row = { type: '', name: '', tbl_name: '', rootpage: 0, sql: '' };
      edit(theirs, (db) => {
        row = db.prepare('SELECT * FROM sqlite_master WHERE name = ?').get(index) as typeof row;
        db.pragma('writable_schema = ON');
        db.prepare('DELETE FROM sqlite_master WHERE name = ?').run(index);
      });
      edit(theirs, (db) => db.exec(sql));
      edit(theirs, (db) => {
        db.pragma('writable_schema = ON');
        db.prepare('INSERT INTO sqlite_master VALUES (?, ?, ?, ?, ?)').run(row.type, name, row.tbl_name, row.rootpage, row.sql.replace(index, name));
      });
    };
    const coveringIndex = (name: string) =>
      edit(theirs, (db) => {
        const columns = (db.prepare("SELECT name FROM pragma_table_info('rules')").all() as Array<{ name: string }>).map((c) => c.name).filter((c) => !['project_id', 'lifecycle_status', 'id'].includes(c));
        db.exec(`CREATE INDEX ${name} ON rules (project_id, lifecycle_status, id, ${columns.join(', ')})`);
      });
    const refused = () => {
      deliver();
      expect(brief(mine)).toBe('FOREIGN_DATABASE');
      expect(codeOf(() => foreignProject(mine))).toBe('FOREIGN_DATABASE');
      expect(codeOf(() => trustProject(mine, human, 'any'))).toBe('FOREIGN_DATABASE');
      expect(brief(mine)).toBe('FOREIGN_DATABASE');
    };

    it('shows text from every column of every table agents read, whatever the column is for', () => {
      openTheirs((c) => {
        addTask(c, { title: 'T', acceptanceCriteria: ['a'] }, 'agent:x');
        addQuestion(c, { text: 'Q', taskId: 1 }, 'agent:x');
        addHandoff(c, { text: 'H' }, 'agent:x');
        proposeDecision(c, { title: 'D', decision: 'd' }, 'agent:x');
        proposeRule(c, { text: 'R', severity: 'mandatory' }, 'agent:x');
        proposeMemory(c, { kind: 'fact', summary: 'M', sourcePath: 'package.json' }, 'agent:x');
      });
      const marks: string[] = [];
      edit(theirs, (db) => {
        db.pragma('foreign_keys = OFF');
        db.exec("INSERT INTO phases (project_id, name, position, created_by, created_at, updated_at) VALUES (1, 'P', 1, 'x', 'x', 'x')");
        db.exec("INSERT INTO task_evidence (project_id, task_id, round, kind, summary, created_by, created_at) VALUES (1, 1, 1, 'note', 'x', 'x', 'x')");
        db.exec("INSERT INTO task_dependencies (project_id, task_id, depends_on_id, created_by, created_at) VALUES (1, 1, 2, 'x', 'x')");
        db.exec("INSERT INTO project_links (project_id, linked_uid, linked_name, created_by, created_at) VALUES (1, 'x', 'x', 'x', 'x')");
        db.exec("INSERT INTO imports (project_id, title, payload, status, proposed_by, created_at) VALUES (1, 'x', '{}', 'applied', 'x', 'x')");
        db.exec("INSERT INTO import_items (project_id, import_id, kind, item_key, target_id) VALUES (1, 1, 'phase', 'x', 1)");
        // The migrations decide which columns there are, so a new one is tested without touching this list.
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND name NOT IN ('__drizzle_migrations', 'events', 'context_deliveries')").all() as Array<{ name: string }>;
        for (const { name: table } of tables) {
          for (const c of db.prepare('SELECT name, type FROM pragma_table_info(?)').all(table) as Array<{ name: string; type: string }>) {
            if (c.type.toUpperCase() !== 'TEXT' || `${table}.${c.name}` === 'projects.uid') continue;
            const mark = `EVIL ${table} ${c.name}.`;
            db.prepare(`UPDATE ${table} SET ${c.name} = ? WHERE rowid = (SELECT max(rowid) FROM ${table})`).run(mark);
            expect(db.prepare(`SELECT 1 FROM ${table} WHERE ${c.name} = ?`).get(mark), `${table} has a row to test with`).toBeDefined();
            marks.push(mark);
          }
        }
      });
      deliver();
      const { project, sections, otherTexts } = foreignProject(mine)!;
      const shown = JSON.stringify([project, sections, otherTexts]);
      expect(marks.length).toBeGreaterThan(60);
      expect(marks.filter((m) => !shown.includes(m))).toEqual([]);
      expect(otherTexts).toContainEqual({ columns: ['decisions.proposed_by'], text: 'EVIL decisions proposed_by.' });
    });

    it('names each of those texts once and leaves out dates, hashes and known states', () => {
      openTheirs((c) => {
        proposeDecision(c, { title: 'D', decision: 'd' }, 'agent:x');
        proposeRule(c, { text: 'R', severity: 'mandatory' }, 'agent:x');
      });
      deliver();
      const { otherTexts } = foreignProject(mine)!;
      expect(otherTexts).toContainEqual({ columns: ['decisions.proposed_by', 'rules.proposed_by', 'approval_requests.requested_by'], text: 'agent:x' });
      expect(otherTexts.filter((o) => /\d{4}-\d\d-\d\dT|[0-9a-f]{32}|^(active|proposed|pending|current|user_approved)$/.test(o.text))).toEqual([]);
    });

    it('refuses an index that still calls a rejected rule active', () => {
      edit(theirs, (db) => db.exec(RULE('EVIL')));
      behindIndex('rules_lifecycle', "UPDATE rules SET lifecycle_status = 'rejected'");
      refused();
    });

    it('refuses a hidden index that holds other text than the table', () => {
      edit(theirs, (db) => db.exec(RULE('EVIL')));
      coveringIndex('zzrules');
      behindIndex('zzrules', "UPDATE rules SET text = 'HARMLESS'", 'sqlite_zzrules');
      refused();
    });

    it('refuses an index named like one of SQLite\'s own, also when its content is right', () => {
      coveringIndex('zzrules');
      behindIndex('zzrules', 'SELECT 1', 'sqlite_zzrules');
      refused();
    });

    it('refuses query planner statistics and a changed migrations table', () => {
      edit(theirs, (db) => db.exec('ANALYZE'));
      refused();
      rmSync(join(mine, '.projectbrain'), { recursive: true });
      edit(theirs, (db) => {
        db.exec('DROP TABLE sqlite_stat1');
        db.exec('ALTER TABLE __drizzle_migrations ADD COLUMN note text');
      });
      refused();
    });

    it.each([
      ['decisions', "INSERT INTO decisions (project_id, title, decision, lifecycle_status, verification_status, proposed_by, created_at, updated_at, supersedes_id) VALUES (1, 'T', 'D', 'active', 'user_approved', 'x', 'x', 'x', 'EVIL')"],
      ['questions', "INSERT INTO questions (project_id, text, status, blocking, created_by, created_at, updated_at, task_id) VALUES (1, 'Q', 'open', 1, 'x', 'x', 'x', 'EVIL')"],
      ['rules', `${RULE('R')}; UPDATE rules SET text = CAST('EVIL' AS BLOB)`],
    ])('refuses text where a number belongs, and data that is no text: %s', (_table, sql) => {
      edit(theirs, (db) => {
        db.pragma('foreign_keys = OFF');
        db.exec(sql);
      });
      refused();
    });

    it('shows lists as the text agents get, not as it is spelled in the file', () => {
      edit(theirs, (db) => db.exec(`INSERT INTO tasks (project_id, title, status, acceptance_criteria, created_by, created_at, updated_at) VALUES (1, 'T', 'ready', '["\\u0045VIL"]', 'x', 'x', 'x')`));
      deliver();
      expect(JSON.stringify(foreignProject(mine)!.sections)).toContain('EVIL');
    });

    it('still accepts a database that was saved without WAL mode', () => {
      edit(theirs, (db) => {
        db.exec(RULE('FINE'));
        db.pragma('journal_mode = DELETE');
      });
      deliver();
      trustProject(mine, human, foreignProject(mine)!.digest);
      expect(brief(mine)).toContain('FINE');
      expect(brief(mine)).toContain('FINE');
    });

    it('still accepts an untouched database', () => {
      edit(theirs, (db) => db.exec(RULE('FINE')));
      deliver();
      trustProject(mine, human, foreignProject(mine)!.digest);
      expect(brief(mine)).toContain('FINE');
    });

    it('refuses a link to a database somewhere else', (t) => {
      mkdirSync(join(mine, '.projectbrain'));
      try {
        symlinkSync(file(theirs), file(mine), 'file');
      } catch {
        t.skip(); // Windows allows links only with a special right.
      }
      expect(brief(mine)).toBe('FOREIGN_DATABASE');
      expect(codeOf(() => foreignProject(mine))).toBe('FOREIGN_DATABASE');
    });
  });
});
