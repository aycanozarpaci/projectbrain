import Database from 'better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { MIGRATIONS_FOLDER } from './connection.js';

/** The tables whose text can reach an agent, with every column that carries it. The binding ones come last. */
const AGENT_TEXT = {
  project_links: { label: [], text: ['linked_name', 'linked_uid'] },
  imports: { label: ['status'], text: ['title', 'payload'] },
  approval_requests: { label: ['status', 'action'], text: ['summary', 'resolution_reason'] },
  tasks: { label: ['status'], text: ['title', 'description', 'acceptance_criteria'] },
  task_evidence: { label: ['kind'], text: ['summary', 'details'] },
  phases: { label: ['state'], text: ['key', 'name', 'description', 'state_note'] },
  questions: { label: ['status'], text: ['text', 'answer'] },
  handoff_notes: { label: ['author'], text: ['text'] },
  memory_entries: { label: ['lifecycle_status', 'kind'], text: ['fact_key', 'summary', 'value'] },
  decisions: { label: ['lifecycle_status'], text: ['title', 'decision', 'context', 'consequences'] },
  rules: { label: ['lifecycle_status', 'severity'], text: ['text', 'scope'] },
} as const;

export type PeekTable = keyof typeof AGENT_TEXT;

/** What a database says about itself, read without migrating or writing to it. */
export interface DatabasePeek {
  /** The first project row; null when there is none (or no such table). */
  project: { name: string; uid: string | null } | null;
  /** Every row, whatever its status or project, since search can return inactive ones too. */
  sections: Array<{ table: PeekTable; rows: Array<{ label: string; texts: string[] }> }>;
  /** Tables and columns an older ProjectBrain did not have yet. */
  missing: string[];
}

interface SchemaRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

/** The migrator's own table. Its spacing and quotes depend on the drizzle version, so only those are left out of the comparison. */
const MIGRATIONS_TABLE = 'CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)';
const sqlOf = (o: SchemaRow) => (o.type === 'table' && o.name === '__drizzle_migrations' && o.sql !== null ? o.sql.replace(/["`\s]+/g, ' ').replace(/ ?([(),]) ?/g, '$1').trim() : o.sql);
const schemaOf = (db: Database.Database) => db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master').all() as SchemaRow[];

/**
 * Whether the file has exactly the schema ProjectBrain's migrations make, up to the one it names as
 * its last. A trigger, a view, a computed column or a foreign-key action could change what the file
 * says after a person read it, so anything else is not a ProjectBrain database. Nothing is exempt:
 * SQLite's own tables and indexes have to be the ones the migrations bring about too.
 */
function hasOwnSchema(sqlite: Database.Database): boolean {
  const schema = schemaOf(sqlite);
  const bookkeeping = schema.some((o) => o.type === 'table' && o.name === '__drizzle_migrations');
  const last = bookkeeping
    ? (sqlite.prepare('SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1').get() as { created_at: unknown } | undefined)
    : undefined;
  const reference = new Database(':memory:');
  try {
    if (bookkeeping) reference.exec(MIGRATIONS_TABLE);
    for (const m of readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER })) {
      // The same comparison the migrator uses to decide what still has to run.
      if (last !== undefined && !(Number(last.created_at) < m.folderMillis)) for (const statement of m.sql) reference.exec(statement);
    }
    const text = (rows: SchemaRow[]) => JSON.stringify(rows.map((o) => [o.type, o.name, o.tbl_name, sqlOf(o)]).sort());
    return text(schema) === text(schemaOf(reference));
  } finally {
    reference.close();
  }
}

/**
 * Whether every index says the same as its table. Queries may read an index where this file reads
 * the table, so a file whose index was changed by hand could show a person one rule and give
 * agents another. "quick_check" does not compare them.
 */
const isIntact = (sqlite: Database.Database) => {
  const result = sqlite.prepare('PRAGMA integrity_check').pluck().all();
  return result.length === 1 && result[0] === 'ok';
};

/**
 * Whether every value has the type of its column. SQLite would keep text in a number's place, and
 * such columns (the task of a note, the decision another one replaces) are not shown to the person
 * who decides about the file, although agents read them.
 */
function hasOwnTypes(sqlite: Database.Database): boolean {
  const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
  for (const { name: table } of schemaOf(sqlite).filter((o) => o.type === 'table' && o.name !== '__drizzle_migrations')) {
    for (const { name, type } of sqlite.prepare('SELECT name, type FROM pragma_table_info(?)').all(table) as Array<{ name: string; type: string }>) {
      const own = { INTEGER: 'integer', TEXT: 'text' }[type.toUpperCase()];
      if (own !== undefined && sqlite.prepare(`SELECT 1 FROM ${quoted(table)} WHERE typeof(${quoted(name)}) NOT IN (?, 'null') LIMIT 1`).get(own) !== undefined) return false;
    }
  }
  return true;
}

/** Columns that hold JSON: shown as the text agents get, since JSON can spell every letter as a number. */
const JSON_TEXT = new Set(['tasks.acceptance_criteria', 'imports.payload', 'memory_entries.value']);
function decoded(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value));
  } catch {
    return value;
  }
}

/**
 * Reads a database that is not trusted yet; null when its schema is not ProjectBrain's own or its
 * content contradicts itself. The caller passes a private copy, because SQLite leaves WAL files beside even a file it only reads.
 */
export function peekDatabase(file: string): DatabasePeek | null {
  const sqlite = new Database(file, { fileMustExist: true, timeout: 5000 });
  try {
    if (!hasOwnSchema(sqlite) || !isIntact(sqlite) || !hasOwnTypes(sqlite)) return null;
    const columns = (table: string) => new Set((sqlite.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map((c) => c.name));
    const projectColumns = columns('projects');
    const row = projectColumns.has('name')
      ? (sqlite.prepare(`SELECT name, ${projectColumns.has('uid') ? 'uid' : 'NULL AS uid'} FROM projects ORDER BY id LIMIT 1`).get() as { name: unknown; uid: unknown } | undefined)
      : undefined;
    const missing: string[] = [];
    const sections = (Object.keys(AGENT_TEXT) as PeekTable[]).map((table) => {
      const { label, text } = AGENT_TEXT[table];
      const present = columns(table);
      const have = (names: readonly string[]) => names.filter((n) => present.has(n));
      if (present.size === 0) missing.push(table);
      else for (const n of [...label, ...text]) if (!present.has(n)) missing.push(`${table}.${n}`);
      const wanted = [...have(label), ...have(text)];
      if (wanted.length === 0) return { table, rows: [] };
      // Table and column names come from the constant above, never from the file.
      const rows = sqlite.prepare(`SELECT ${wanted.join(', ')} FROM ${table} ORDER BY rowid`).all() as Array<Record<string, unknown>>;
      const values = (r: Record<string, unknown>, names: readonly string[]) => have(names).filter((n) => r[n] !== null && r[n] !== '' && r[n] !== '[]').map((n) => (JSON_TEXT.has(`${table}.${n}`) ? decoded(String(r[n])) : String(r[n])));
      return { table, rows: rows.map((r) => ({ label: values(r, label).join(', '), texts: values(r, text) })) };
    });
    return { project: row === undefined ? null : { name: String(row.name), uid: typeof row.uid === 'string' ? row.uid : null }, sections, missing };
  } finally {
    sqlite.close();
  }
}
