import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getBriefContext } from '../src/context-engine.js';
import { openProject } from '../src/context.js';
import { foreignProject } from '../src/known-projects.js';
import { initProject } from '../src/project-service.js';
import { proposeRule } from '../src/proposals.js';
import { listRules } from '../src/queries.js';
import { registerProject } from '../src/registry.js';
import { addTask, listTasks } from '../src/tasks.js';
import { trustProject, type HumanConfirmation } from '../src/trusted/index.js';
import { approve } from './approve.js';
import { makeTsApp, removeDir, tempDir } from './helpers.js';

/** What everyday use of one database has to survive: several processes, crashes, an older ProjectBrain. */
const Database = createRequire(new URL('../../db/package.json', import.meta.url))('better-sqlite3') as new (file: string) => { exec(sql: string): unknown; pragma(sql: string): unknown; prepare(sql: string): { all(): unknown[] }; close(): unknown };
const CORE = new URL('../dist/index.js', import.meta.url).href;
const human: HumanConfirmation = { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' };

describe('everyday use of a project database', () => {
  const previousHome = process.env.PROJECTBRAIN_HOME;
  let base: string;
  let mine: string;
  const file = (suffix = '') => join(mine, '.projectbrain', `brain.db${suffix}`);
  const args = (script: string) => ['--input-type=module', '-e', `const c = await import(${JSON.stringify(CORE)}); const root = process.argv[1]; ${script}`, mine];
  /** Runs `script` in another process; it may kill itself. */
  const elsewhere = (script: string) => expect(spawnSync(process.execPath, args(script), { env: process.env, encoding: 'utf8' }).stderr).toBe('');
  /** Runs `script` in `count` processes at once and returns what went wrong. */
  const atOnce = (count: number, script: string) =>
    Promise.all(
      Array.from({ length: count }, () => new Promise<string>((done) => {
        const p = spawn(process.execPath, args(script), { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        p.stderr.on('data', (d) => (err += String(d)));
        p.on('close', (code) => done(code === 0 ? '' : err));
      })),
    );
  const KILL = "process.kill(process.pid, 'SIGKILL');";
  const titles = () => {
    const ctx = openProject(mine);
    try {
      return listTasks(ctx).map((t) => t.title).sort();
    } finally {
      ctx.close();
    }
  };

  beforeEach(() => {
    base = tempDir();
    mine = join(base, 'mine');
    mkdirSync(mine);
    makeTsApp(mine);
    process.env.PROJECTBRAIN_HOME = join(base, 'home');
  });
  afterEach(() => {
    process.env.PROJECTBRAIN_HOME = previousHome;
    removeDir(base);
  });

  it('follows changes made through several open connections', () => {
    const a = initProject(mine).ctx;
    const b = openProject(mine);
    approve(a, Number(proposeRule(a, { text: 'Mine', severity: 'mandatory' }, 'agent:x').approval.ref.slice(2)), human);
    expect(listRules(b, ['active']).map((r) => r.text)).toEqual(['Mine']);
    a.close();
    b.close();
    b.close();
    const c = openProject(mine);
    expect(listRules(c, ['active'])).toHaveLength(1);
    c.close();
  });

  it('opens as before after a process was killed, and keeps what was written', () => {
    initProject(mine).ctx.close();
    for (let i = 0; i < 2; i += 1) {
      elsewhere(`c.addTask(c.openProject(root), { title: 'KEPT' }, 'agent:x'); ${KILL}`);
      expect(statSync(file('-wal')).size).toBeGreaterThan(0);
      expect(titles()).toHaveLength(i + 1);
      expect(existsSync(file('-wal'))).toBe(false);
    }
  });

  it('keeps working in open connections when one of several processes is killed', () => {
    const { ctx: a } = initProject(mine);
    const b = openProject(mine);
    addTask(b, { title: 'B' }, 'agent:x');
    addTask(a, { title: 'A' }, 'agent:x');
    elsewhere(`c.addTask(c.openProject(root), { title: 'KEPT' }, 'agent:x'); ${KILL}`);
    b.close();
    addTask(a, { title: 'A2' }, 'agent:x');
    expect(getBriefContext(a)).toContain('ProjectBrain');
    a.close();
    expect(titles()).toEqual(['A', 'A2', 'B', 'KEPT']);
  });

  it('keeps nothing of a write whose process was killed before it was finished, and holds nobody up', () => {
    initProject(mine).ctx.close();
    elsewhere(`const x = c.openProject(root); c.addTask(x, { title: 'KEPT' }, 'agent:x'); x.conn.sqlite.exec("BEGIN IMMEDIATE; UPDATE tasks SET title = 'HALF'"); ${KILL}`);
    const started = Date.now();
    expect(titles()).toEqual(['KEPT']);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it.each([
    ['was killed right after closing the database', `x.close(); ${KILL}`],
    ['ended without closing it', ''],
  ])('opens after a process %s', (_name, end) => {
    initProject(mine).ctx.close();
    elsewhere(`const x = c.openProject(root); c.addTask(x, { title: 'KEPT' }, 'agent:x'); ${end}`);
    expect(titles()).toEqual(['KEPT']);
  });

  it('survives many processes that open, write and close at once', async () => {
    initProject(mine).ctx.close();
    expect(await atOnce(5, "for (let i = 0; i < 8; i++) { const x = c.openProject(root); c.addTask(x, { title: 't' }, 'agent:x'); x.close(); }")).toEqual(['', '', '', '', '']);
    expect(titles()).toHaveLength(40);
  }, 60_000);

  it('makes one project when several processes run the first init at once', async () => {
    expect(await atOnce(5, "const { ctx } = c.initProject(root); c.addTask(ctx, { title: 't' }, 'agent:x'); ctx.close();")).toEqual(['', '', '', '', '']);
    expect(titles()).toHaveLength(5);
    const ctx = openProject(mine);
    expect(ctx.conn.sqlite.prepare('SELECT count(*) AS n FROM projects').get()).toEqual({ n: 1 });
    ctx.close();
  }, 60_000);

  it('keeps the WAL file short in one long session', () => {
    const { ctx } = initProject(mine);
    const text = 'x'.repeat(9000);
    for (let i = 0; i < 160; i += 1) addTask(ctx, { title: `t${i}`, description: text }, 'agent:x');
    expect(statSync(file('-wal')).size).toBeLessThan(6_000_000);
    ctx.close();
    expect(readdirSync(join(mine, '.projectbrain')).filter((f) => f.startsWith('brain.db'))).toEqual(['brain.db']);
  });

  it('asks once: an accepted project opens without a question from then on', () => {
    process.env.PROJECTBRAIN_HOME = join(base, 'their-home');
    initProject(mine).ctx.close();
    process.env.PROJECTBRAIN_HOME = join(base, 'home');
    trustProject(mine, human, foreignProject(mine)!.digest);
    for (const title of ['A', 'B']) {
      const { ctx, result } = initProject(mine);
      expect(result.created).toBe(false);
      addTask(ctx, { title }, 'agent:x');
      ctx.close();
      expect(foreignProject(mine)).toBeNull();
    }
    elsewhere(`c.addTask(c.openProject(root), { title: 'C' }, 'agent:x'); ${KILL}`);
    expect(foreignProject(mine)).toBeNull();
    expect(titles()).toEqual(['A', 'B', 'C']);
  });

  it('goes on with the database of an init that was stopped, without a question', () => {
    initProject(mine).ctx.close();
    rmSync(process.env.PROJECTBRAIN_HOME!, { recursive: true });
    const db = new Database(file());
    db.pragma('foreign_keys = OFF');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations'").all() as Array<{ name: string }>;
    for (const { name } of tables) if (!name.includes('_fts') && !name.startsWith('fts')) db.exec(`DELETE FROM ${name}`);
    db.close();
    expect(() => openProject(mine)).toThrow(/has no project; run "projectbrain init"/);
    expect(foreignProject(mine)).toBeNull();
    const { ctx, result } = initProject(mine);
    expect(result.created).toBe(true);
    ctx.close();
    expect(titles()).toEqual([]);
    // The same with the empty file SQLite leaves when it was stopped even earlier.
    rmSync(process.env.PROJECTBRAIN_HOME!, { recursive: true });
    for (const n of readdirSync(join(mine, '.projectbrain'))) if (n.startsWith('brain.db')) rmSync(file(n.slice('brain.db'.length)));
    writeFileSync(file(), '');
    initProject(mine).ctx.close();
    expect(titles()).toEqual([]);
  });

  it('opens a registered project of an older version also when the record cannot be written', () => {
    const { ctx } = initProject(mine);
    addTask(ctx, { title: 'OLD' }, 'agent:x');
    registerProject({ uid: ctx.uid, name: 'mine', root: mine });
    ctx.close();
    const known = join(process.env.PROJECTBRAIN_HOME!, 'known');
    rmSync(known, { recursive: true });
    writeFileSync(known, 'a file where the folder belongs');
    expect(titles()).toEqual(['OLD']);
    rmSync(known);
    expect(titles()).toEqual(['OLD']);
    expect(readdirSync(known).filter((n) => n.endsWith('.json'))).toHaveLength(1);
  });
});
