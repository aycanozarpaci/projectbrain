import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proposeRule } from '@projectbrain/core';
import { makeTsApp, removeDir, tempDir } from '../../../packages/core/test/helpers.js';
import { CLI_CATALOGS, CORE_CATALOGS, RECORD_CATALOGS } from '../src/i18n.js';
import type { Io } from '../src/io.js';
import { buildProgram, main } from '../src/main.js';
import { nonInteractive, run } from './helpers.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const CORE_SOURCES = ['shared', 'db', 'core'].map((p) => fileURLToPath(new URL(`../../../packages/${p}/src/`, import.meta.url)));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sourceFiles(join(dir, e.name)) : e.name.endsWith('.ts') && !e.name.startsWith('i18n') ? [join(dir, e.name)] : [],
  );
}

/** Every string literal passed to fn('…') in these files. */
function literalsOf(fn: string, files: string[]): Set<string> {
  const found = new Set<string>();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    expect(text, `${file}: ${fn}() takes a string literal, not a template`).not.toMatch(new RegExp(`\\b${fn}\\(\\s*\``));
    for (const m of text.matchAll(new RegExp(`\\b${fn}\\(\\s*(['"])((?:\\\\.|(?!\\1).)*)\\1`, 'g'))) found.add(m[2]!.replace(/\\(.)/g, '$1'));
  }
  return found;
}

/** Every message the CLI writes through tx('…'). */
const messages = () => literalsOf('tx', sourceFiles(SRC));
/** Every template core writes through msg('…'). */
const coreTemplates = () => literalsOf('msg', CORE_SOURCES.flatMap(sourceFiles));
/** Every record template core writes through rec('…'). */
const recordTemplates = () => literalsOf('rec', CORE_SOURCES.flatMap(sourceFiles));

/** Every help text: descriptions of commands, options and arguments, and Commander's own two. */
function helpTexts(): Set<string> {
  const io: Io = { cwd: process.cwd(), out: () => {}, err: () => {}, prompter: nonInteractive };
  const found = new Set<string>(['display help for command', 'output the version number']);
  const walk = (cmd: Command) => {
    if (cmd.description()) found.add(cmd.description());
    for (const o of cmd.options) if (o.description) found.add(o.description);
    for (const a of cmd.registeredArguments) if (a.description) found.add(a.description);
    cmd.commands.forEach(walk);
  };
  walk(buildProgram(io));
  return found;
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('terminal language', () => {
  it('writes every core error as a msg() template, so the terminal can translate it', () => {
    for (const file of CORE_SOURCES.flatMap(sourceFiles)) {
      const text = readFileSync(file, 'utf8');
      expect(text, `${file}: PbError messages are built with msg()`).not.toMatch(/new PbError\(\s*'[A-Z_]+',\s*[`'"]/);
    }
  });

  for (const [what, catalogs, needed] of [
    ['messages and help texts', CLI_CATALOGS, () => new Set([...messages(), ...helpTexts()])],
    ['core templates', CORE_CATALOGS, coreTemplates],
    ['record templates', RECORD_CATALOGS, recordTemplates],
  ] as const) {
    it(`has every ${what} in every language, with the same placeholders, and nothing unused`, () => {
      checkCatalogs(catalogs, needed());
    });
  }

  function checkCatalogs(catalogs: typeof CLI_CATALOGS, needed: Set<string>) {
    expect(needed.size).toBeGreaterThan(40);
    for (const [lang, catalog] of Object.entries(catalogs)) {
      const missing = [...needed].filter((k) => !(k in catalog));
      expect(missing, `${lang}: missing translations`).toEqual([]);
      const unused = Object.keys(catalog).filter((k) => !needed.has(k));
      expect(unused, `${lang}: translations nothing uses`).toEqual([]);
      for (const [source, text] of Object.entries(catalog)) {
        expect(placeholders(text), `${lang}: placeholders of "${source}"`).toEqual(placeholders(source));
        expect(text.trim(), `${lang}: empty translation of "${source}"`).not.toBe('');
      }
    }
  }

  describe('in Turkish', () => {
    let root: string;
    beforeEach(async () => {
      root = tempDir();
      makeTsApp(root);
      await run(root, ['init']);
    });
    afterEach(() => removeDir(root));

    const runIn = async (args: string[], language: Io['language'] = 'tr') => {
      let stdout = '';
      let stderr = '';
      const io: Io = { cwd: root, out: (t) => (stdout += t), err: (t) => (stderr += t), prompter: nonInteractive, language };
      const code = await main(args, io);
      return { code, stdout, stderr };
    };

    it('is English in a language only the dashboard has', async () => {
      const german = await runIn(['status'], 'de');
      expect(german.code).toBe(0);
      // Every status looks at the project again, so only the time of that look may differ.
      const text = (out: string): string => out.replace(/Last check: \S+/, 'Last check: -');
      expect(text(german.stdout)).toBe(text((await runIn(['status'], 'en')).stdout));
      expect(german.stdout).toContain('Last check: ');
      expect((await runIn(['status', '--nope'], 'de')).stderr).toContain("unknown option '--nope'");
    });

    it('speaks the setting language to people: messages, help and command-line errors', async () => {
      const status = await runIn(['status']);
      expect(status.code).toBe(0);
      expect(status.stdout).toContain('Görevler:');
      expect(status.stdout).toContain('Proje:');

      const help = await runIn(['tasks', '--help']);
      expect(help.stdout).toContain('Kullanım:');
      expect(help.stdout).toContain('Komutlar:');
      expect(help.stdout).toContain('komut için yardımı göster');

      const unknown = await runIn(['status', '--colour']);
      expect(unknown.code).toBe(1);
      expect(unknown.stderr).toContain("hata: bilinmeyen seçenek '--colour'");

      const refused = await runIn(['review', 'approve', 'A-1']);
      expect(refused.stderr).toMatch(/^hata: /);

      // Errors and checks from core, too; the text people wrote stays as written.
      expect((await runIn(['tasks', 'show', 'T-99'])).stderr).toBe('hata: T-99 bulunamadı\n');
      await run(root, ['tasks', 'add', 'Checkout', '--criteria', 'tests pass', '--ready']);
      await run(root, ['tasks', 'move', 'T-1', 'in_progress']);
      expect((await runIn(['tasks', 'move', 'T-1', 'in_review'])).stderr).toContain('1. ölçüt için kanıt yok: tests pass');
      const doctor = await runIn(['doctor']);
      expect(doctor.stdout).toContain('olay günlüğü');
      expect(doctor.stdout).not.toContain('hash chain intact');
    });

    it('keeps --json, the agent hook and agent text in English', async () => {
      const c = (await import('@projectbrain/core')).openProject(root);
      try {
        proposeRule(c, { text: 'Never edit applied migrations', severity: 'mandatory' }, 'agent:codex');
      } finally {
        c.close();
      }
      const json = await runIn(['rules', 'propose', 'Keep it small', '--json']);
      expect(JSON.parse(json.stdout).approval.summary).toMatch(/^Mandatory rule/);
      const missing = await runIn(['tasks', 'show', 'T-99', '--json']);
      expect(JSON.parse(missing.stdout).error.message).toMatch(/does not exist/);

      const hook = await runIn(['context', '--brief']);
      expect(hook.stdout).toContain('ProjectBrain');
      expect(hook.stdout).not.toMatch(/Görev|onay bekliyor/);
      expect((await runIn(['context'])).stdout).toContain('# ProjectBrain context');

      // English is the default when no language is set.
      expect((await run(root, ['status'])).stdout).toContain('Tasks:');
    });
  });
});
