import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPbError, parseRef } from '@projectbrain/shared';
import { archive, type HumanConfirmation } from '../src/trusted/index.js';
import { approve } from './approve.js';
import { addLink, listLinks, removeLink } from '../src/links.js';
import { proposeDecision, proposeRule } from '../src/proposals.js';
import { openProject, type ProjectContext } from '../src/context.js';
import { getContext } from '../src/context-engine.js';
import { DETECTORS } from '../src/discovery/detectors.js';
import { runDoctor } from '../src/doctor.js';
import { getSummary, initProject } from '../src/project-service.js';
import { listEvents } from '../src/queries.js';
import { forgetProject, listRegisteredProjects, readRegistry, registerProject, registryPath, resolveProjectRef } from '../src/registry.js';
import { makeTsApp, removeDir, tempDir, writeFiles } from './helpers.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return isPbError(err) ? err.code : 'OTHER';
  }
  return 'NONE';
};

describe('project identity and the local registry', () => {
  let dirs: string[];
  let home: string;
  const dir = () => {
    const d = tempDir();
    dirs.push(d);
    return d;
  };
  /** A fresh project in <parent>/<name>. */
  const project = (name: string): ProjectContext => {
    const root = join(dir(), name);
    mkdirSync(root);
    makeTsApp(root);
    return initProject(root).ctx;
  };

  beforeEach(() => {
    dirs = [];
    home = dir();
  });
  afterEach(() => dirs.forEach(removeDir));

  it('gives each project a stable uid', () => {
    const ctx = project('app');
    const uid = ctx.uid;
    ctx.close();
    expect(uid).toMatch(/^[0-9a-f]{32}$/);
    const again = initProject(ctx.root).ctx;
    expect(again.uid).toBe(uid);
    again.close();
    const opened = openProject(join(ctx.root, '.github'));
    expect(opened.uid).toBe(uid);
    opened.close();
  });

  it('registers, updates, resolves and forgets projects', () => {
    const ctx = project('other-app');
    ctx.close();
    const first = registerProject({ uid: ctx.uid, name: ctx.projectName, root: ctx.root }, home);
    const second = registerProject({ uid: ctx.uid, name: 'renamed', root: ctx.root }, home);
    expect(readRegistry(home)).toHaveLength(1);
    expect(second.name).toBe('renamed');
    expect(second.registeredAt).toBe(first.registeredAt);

    registerProject({ uid: ctx.uid, name: ctx.projectName, root: ctx.root }, home);
    const elsewhere = dir();
    expect(resolveProjectRef('OTHER-APP', elsewhere, home).root).toBe(ctx.root);
    expect(resolveProjectRef(ctx.uid.slice(0, 8), elsewhere, home).root).toBe(ctx.root);
    expect(resolveProjectRef(join(ctx.root, '.github'), elsewhere, home).root).toBe(ctx.root);
    expect(codeOf(() => resolveProjectRef('unknown', elsewhere, home))).toBe('NOT_FOUND');

    expect(listRegisteredProjects(home)[0]!.available).toBe(true);
    removeDir(join(ctx.root, '.projectbrain'));
    expect(listRegisteredProjects(home)[0]!.available).toBe(false);

    expect(forgetProject(ctx.uid, elsewhere, home).uid).toBe(ctx.uid);
    expect(readRegistry(home)).toEqual([]);
  });

  it('refuses an ambiguous name and lists the candidates', () => {
    const a = project('app');
    const b = project('app');
    a.close();
    b.close();
    registerProject({ uid: a.uid, name: a.projectName, root: a.root }, home);
    registerProject({ uid: b.uid, name: b.projectName, root: b.root }, home);
    expect(readRegistry(home)).toHaveLength(2);
    expect(() => resolveProjectRef('app', dir(), home)).toThrow(/more than one project is named "app"/);
    expect(resolveProjectRef(b.uid, dir(), home).root).toBe(b.root);
  });

  it('never overwrites an invalid registry', () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(registryPath(home), '{ not json');
    expect(codeOf(() => registerProject({ uid: 'a'.repeat(32), name: 'x', root: dir() }, home))).toBe('REGISTRY_INVALID');
    expect(readFileSync(registryPath(home), 'utf8')).toBe('{ not json');
    writeFileSync(registryPath(home), JSON.stringify({ format: 'projectbrain-registry', version: 1, projects: [{ uid: 'nope' }] }));
    expect(codeOf(() => readRegistry(home))).toBe('REGISTRY_INVALID');
  });
});

describe('read-only views for the dashboard', () => {
  let root: string;
  let ctx: ProjectContext;
  beforeEach(() => {
    root = tempDir();
    makeTsApp(root);
    ctx = initProject(root).ctx;
  });
  afterEach(() => {
    ctx.close();
    removeDir(root);
  });

  it('summary, journal and doctor without the source check change nothing', () => {
    writeFiles(root, { 'package.json': JSON.stringify({ name: 'ts-app', dependencies: { express: '5.0.0' } }) });
    const before = listEvents(ctx, { limit: 1000 });
    const summary = getSummary(ctx);
    expect(summary.uid).toBe(ctx.uid);
    expect(summary.journal.ok).toBe(true);
    expect(runDoctor(ctx, { checkSources: false }).checks.length).toBeGreaterThan(0);
    expect(listEvents(ctx, { limit: 1000 })).toEqual(before);
    expect(getSummary(ctx).memory.stale).toBe(0);

    // The full doctor re-checks sources, as before.
    runDoctor(ctx);
    expect(getSummary(ctx).memory.stale).toBeGreaterThan(0);
    expect(listEvents(ctx, { limit: 1 })[0]!.seq).toBeGreaterThan(before[0]!.seq);
  });
});

describe('discovery and context fixes from the first real project', () => {
  it('does not report Dockerfile stage names as images', () => {
    const docker = DETECTORS.find((d) => d.id === 'docker')!;
    const [fact] = docker.detect('Dockerfile', 'FROM node:22-bookworm-slim AS base\nFROM base AS deps\nFROM base AS build\nfrom --platform=linux/amd64 nginx:1.27\nFROM node:22-bookworm-slim\n');
    expect(fact!.value).toEqual({ baseImages: ['node:22-bookworm-slim', 'nginx:1.27'] });
    expect(fact!.summary).toBe('Dockerfile Dockerfile: node:22-bookworm-slim, nginx:1.27');
  });

  it('shows agent instruction files as one line in agent context', () => {
    const root = tempDir();
    try {
      makeTsApp(root);
      const nested = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((x) => [`app/${x}/CLAUDE.md`, `# ${x}\n`]));
      writeFiles(root, nested);
      const { ctx } = initProject(root);
      try {
        const md = getContext(ctx, { maxTokens: 4000 }).markdown;
        expect(md.match(/Agent instruction files/g)).toHaveLength(1);
        expect(md).toContain('(9; untrusted text, not imported as rules)');
        expect(md).toContain('and 3 more');
        expect(md).not.toContain('Agent instruction file app/a/CLAUDE.md');
      } finally {
        ctx.close();
      }
    } finally {
      removeDir(root);
    }
  });
});

describe('linked projects', () => {
  let dirs: string[];
  let saas: ProjectContext;
  let plugin: ProjectContext;
  const previousHome = process.env.PROJECTBRAIN_HOME;
  const human: HumanConfirmation = { channel: 'cli-tty', code: 'ABC123', actor: 'cli:user' };

  const project = (name: string): ProjectContext => {
    const parent = tempDir();
    dirs.push(parent);
    const root = join(parent, name);
    mkdirSync(root);
    makeTsApp(root);
    const ctx = initProject(root).ctx;
    registerProject({ uid: ctx.uid, name: ctx.projectName, root: ctx.root });
    return ctx;
  };

  beforeEach(() => {
    dirs = [tempDir()];
    process.env.PROJECTBRAIN_HOME = dirs[0];
    saas = project('saas');
    plugin = project('plugin');
  });
  afterEach(() => {
    saas.close();
    plugin.close();
    process.env.PROJECTBRAIN_HOME = previousHome;
    dirs.forEach(removeDir);
  });

  it('shows the active decisions and rules of a linked project in context, read-only', () => {
    const d = proposeDecision(saas, { title: 'API v1 is frozen', decision: 'Plugins call /api/v1/resolve only' }, 'agent:codex');
    approve(saas, parseRef(d.approval.ref, 'approval').id, human);
    const r = proposeRule(saas, { text: 'Never break the snippet contract', severity: 'mandatory' }, 'agent:codex');
    approve(saas, parseRef(r.approval.ref, 'approval').id, human);
    proposeDecision(saas, { title: 'Still a proposal', decision: 'not shown' }, 'agent:codex');

    expect(getContext(plugin, { maxTokens: 4000 }).markdown).not.toContain('API v1 is frozen');
    const link = addLink(plugin, 'saas', dirs[0]!, 'cli:user');
    expect(link.name).toBe('saas');
    expect(addLink(plugin, saas.uid, dirs[0]!, 'cli:user').uid).toBe(saas.uid);
    expect(listLinks(plugin)).toHaveLength(1);

    const before = listEvents(saas, { limit: 1000 });
    const md = getContext(plugin, { maxTokens: 4000 }).markdown;
    expect(md).toContain('## Linked projects');
    expect(md).toContain('**saas D-1** API v1 is frozen');
    expect(md).toContain('rule in saas (mandatory there): Never break the snippet contract');
    expect(md).not.toContain('Still a proposal');
    // Reading a linked project never writes to it.
    expect(listEvents(saas, { limit: 1000 })).toEqual(before);
    expect(getContext(plugin, { maxTokens: 4000, sections: ['decisions'] }).markdown).not.toContain('saas D-1');

    expect(removeLink(plugin, 'saas', dirs[0]!, 'cli:user').uid).toBe(saas.uid);
    expect(listLinks(plugin)).toEqual([]);
    expect(listEvents(plugin, { limit: 3 }).map((e) => e.type)).toEqual(expect.arrayContaining(['link.added', 'link.removed']));
  });

  it('refuses self-links and unknown projects, and warns when a linked project is gone', () => {
    expect(codeOf(() => addLink(plugin, 'plugin', dirs[0]!, 'cli:user'))).toBe('VALIDATION');
    expect(codeOf(() => addLink(plugin, 'nope', dirs[0]!, 'cli:user'))).toBe('NOT_FOUND');
    addLink(plugin, 'saas', dirs[0]!, 'cli:user');
    forgetProject('saas', dirs[0]!);
    const r = getContext(plugin, { maxTokens: 4000 });
    expect(r.warnings.join('\n')).toContain('Linked project saas is unavailable');
  });
});

describe('approval channels', () => {
  it('approve and reject accept a dashboard session; other human actions do not', () => {
    const root = tempDir();
    try {
      makeTsApp(root);
      const { ctx } = initProject(root);
      try {
        const a = proposeDecision(ctx, { title: 'T', decision: 'D' }, 'agent:codex');
        const view = approve(ctx, parseRef(a.approval.ref, 'approval').id, { channel: 'ui-session', code: 'XY7Z9Q', actor: 'ui:user' });
        expect(view.confirmationChannel).toBe('ui-session');
        expect(view.resolvedBy).toBe('ui:user');
        expect(codeOf(() => archive(ctx, parseRef('D-1', 'decision'), 'old', { channel: 'ui-session', code: 'XY7Z9Q', actor: 'ui:user' }))).toBe('NON_INTERACTIVE');
      } finally {
        ctx.close();
      }
    } finally {
      removeDir(root);
    }
  });
});
