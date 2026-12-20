import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTsApp, removeDir, tempDir } from '../../../packages/core/test/helpers.js';
import { openInBrowser } from '../src/open-browser.js';
import { run } from './helpers.js';

describe('several projects: registry, projects and --project', () => {
  let dirs: string[];
  let shop: string;
  let blog: string;
  let elsewhere: string;
  const previousHome = process.env.PROJECTBRAIN_HOME;

  const newDir = () => {
    const d = tempDir();
    dirs.push(d);
    return d;
  };
  const newProject = async (name: string) => {
    const root = join(newDir(), name);
    mkdirSync(root);
    makeTsApp(root);
    const r = await run(root, ['init']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`Registered as project "${name}"`);
    // A refresh of a known project does not announce the registry again.
    const again = await run(root, ['init']);
    expect(again.code).toBe(0);
    expect(again.stdout).not.toContain('Registered as project');
    return root;
  };

  beforeEach(async () => {
    dirs = [];
    // This file gets its own registry, apart from other test files.
    process.env.PROJECTBRAIN_HOME = newDir();
    shop = await newProject('shop');
    blog = await newProject('blog');
    elsewhere = newDir();
  });
  afterEach(() => {
    process.env.PROJECTBRAIN_HOME = previousHome;
    dirs.forEach(removeDir);
  });

  it('lists every registered project with what waits for a person', async () => {
    await run(shop, ['decisions', 'propose', '--title', 'Use SQLite', '--decision', 'local file']);
    const r = await run(elsewhere, ['projects']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/blog\s+[0-9a-f]{8}/);
    expect(r.stdout).toMatch(/shop[\s\S]*1 pending approval/);
    const json = JSON.parse((await run(elsewhere, ['projects', 'list', '--json'])).stdout) as Array<{ name: string; available: boolean }>;
    expect(json.map((p) => p.name)).toEqual(['blog', 'shop']);
    expect(json.every((p) => p.available)).toBe(true);
  });

  it('runs any command against a named project from another directory, without mixing them', async () => {
    expect((await run(elsewhere, ['-p', 'shop', 'tasks', 'add', 'Only in shop'])).code).toBe(0);
    expect((await run(elsewhere, ['--project', 'blog', 'tasks', 'add', 'Only in blog'])).code).toBe(0);
    const shopTasks = JSON.parse((await run(shop, ['tasks', '--json'])).stdout) as Array<{ title: string }>;
    const blogTasks = JSON.parse((await run(elsewhere, ['-p', 'blog', 'tasks', '--json'])).stdout) as Array<{ title: string }>;
    expect(shopTasks.map((t) => t.title)).toEqual(['Only in shop']);
    expect(blogTasks.map((t) => t.title)).toEqual(['Only in blog']);
  });

  it('explains an unknown project and keeps approvals in the terminal', async () => {
    const unknown = await run(elsewhere, ['-p', 'nope', 'status']);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain('registered projects: blog, shop');

    await run(shop, ['decisions', 'propose', '--title', 'Use SQLite', '--decision', 'local file']);
    // --project does not open a way around the typed confirmation.
    expect((await run(elsewhere, ['-p', 'shop', 'review', 'approve', 'A-1'])).code).toBe(3);
  });

  it('forgets a project without touching its database, and adds it back', async () => {
    expect((await run(elsewhere, ['projects', 'forget', 'blog'])).code).toBe(0);
    expect((await run(elsewhere, ['projects'])).stdout).not.toContain('blog');
    expect((await run(blog, ['status'])).code).toBe(0);
    // status registers the project again.
    expect((await run(elsewhere, ['projects'])).stdout).toContain('blog');
    expect((await run(elsewhere, ['projects', 'forget', 'blog'])).code).toBe(0);
    expect((await run(blog, ['projects', 'add'])).stdout).toContain('Registered "blog"');
  });

  it('links projects read-only from the CLI', async () => {
    await run(shop, ['decisions', 'propose', '--title', 'API v1 frozen', '--decision', 'plugins call v1 only']);
    expect((await run(blog, ['links'])).stdout).toContain('No linked projects');
    const added = await run(blog, ['links', 'add', 'shop']);
    expect(added.code).toBe(0);
    expect(added.stdout).toContain('Linked "shop"');
    expect((await run(blog, ['links', 'list', '--json'])).stdout).toContain('"name": "shop"');
    expect((await run(blog, ['links', 'add', 'blog'])).code).toBe(1);
    expect((await run(blog, ['links', 'remove', 'shop'])).stdout).toContain('Unlinked "shop"');
  });

  it('opens only its own loopback dashboard URLs in a browser', () => {
    for (const url of ['https://example.com/', 'http://127.0.0.1:7999/session/a b', 'http://localhost:7999/', 'file:///C:/x', 'http://127.0.0.1:7999/x?y=1&calc']) {
      expect(openInBrowser(url), url).toBe(false);
    }
  });

  it('no longer accepts the old --allow-approvals switch', async () => {
    const r = await run(elsewhere, ['ui', '--allow-approvals', '--port', '65000']);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain("unknown option '--allow-approvals'");
  });
});
