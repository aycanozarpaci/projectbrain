import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { brainView } from '../src/brain.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DOCS = join(ROOT, 'docs');
const read = (file: string) => readFileSync(join(DOCS, file), 'utf8');

/** The project page in docs/ has no build step, so what it says and links to is checked here. */
describe('project page', () => {
  const page = read('index.html');
  const css = read('site.css');

  it('has every file it asks for, and every section it links to', () => {
    const local = [...page.matchAll(/(?:href|src|srcset)="([^"]+)"/g)].map((m) => m[1]!).filter((u) => !/^https:|^\.\/$/.test(u));
    const files = [...local.filter((u) => !u.startsWith('#')), ...[...css.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!), 'images/share.png'];
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter((f) => !existsSync(join(DOCS, f)))).toEqual([]);
    const ids = new Set([...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    expect(local.filter((u) => u.startsWith('#') && !ids.has(u.slice(1)))).toEqual([]);
  });

  it('loads nothing from other sites, as it says', () => {
    expect(page).toContain(`content="default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'"`);
    expect(page).not.toMatch(/(?:src|srcset)="(?:https?:)?\/\//);
    expect([...page.matchAll(/<link rel="([^"]+)"[^>]*href="https?:/g)].map((m) => m[1])).toEqual(['canonical']);
    for (const f of readdirSync(DOCS).filter((f) => /\.(js|css)$/.test(f))) expect(read(f)).not.toMatch(/https?:\/\//);
  });

  it('shows the install command of the package', () => {
    // The published name is given where the package is built.
    const name = /^  name: '([^']+)'/m.exec(readFileSync(join(ROOT, 'scripts/pack-cli.mjs'), 'utf8'))![1];
    const commands = [...page.matchAll(/npm install -g ([^\s"<]+)/g)].map((m) => m[1]);
    expect(commands.length).toBeGreaterThan(0);
    expect(new Set(commands)).toEqual(new Set([name]));
  });

  it('leads to the source and to the package', () => {
    const pack = readFileSync(join(ROOT, 'scripts/pack-cli.mjs'), 'utf8');
    const name = /^  name: '([^']+)'/m.exec(pack)![1];
    const repo = /https:\/\/github\.com\/[\w-]+\/[\w-]+/.exec(pack)![0];
    for (const part of [/<header[\s\S]*?<\/header>/, /<section class="opening"[\s\S]*?<\/section>/, /<section class="setup"[\s\S]*?<\/section>/]) {
      const links = [...part.exec(page)![0].matchAll(/href="(https:[^"]+)"/g)].map((m) => m[1]);
      expect(links).toEqual([repo, `https://www.npmjs.com/package/${name}`]);
    }
  });

  it('draws the same brain as the dashboard', async () => {
    const { shape } = (await import(pathToFileURL(join(DOCS, 'brain.js')).href)) as { shape(): { points: unknown[] } };
    expect(shape().points).toHaveLength(String(brainView('all')).match(/h0/g)!.length);
  });
});
