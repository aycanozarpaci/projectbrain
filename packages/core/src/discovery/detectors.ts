import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import type { JsonValue } from '@projectbrain/shared';
import { baseOf, dirOf, isRecord, stringOrUndefined } from '../util.js';
import { rec, renderRecord, type RecordText } from '../record-language.js';
import { UnparseableError, type Detector, type Fact } from './types.js';
import { packageManagerText, versionText } from './version-text.js';

/** What every fact key looks like, e.g. "node.frameworks@apps/web". Agents cannot propose such keys. */
export const DISCOVERY_KEY = /^(agents|ci|dart|discovery|docker|docs|flutter|git|node|php|python)\.[a-z]+@/i;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function parseJson(rel: string, content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    throw new UnparseableError(`${rel} is not valid JSON`);
  }
}

function parseYamlDoc(rel: string, content: string): unknown {
  try {
    return parseYaml(content, { maxAliasCount: 100 });
  } catch {
    throw new UnparseableError(`${rel} is not valid YAML`);
  }
}

/** The summary is a record template, so it can be written in the project's record language. */
function fact(key: string, source: string, text: RecordText, value: JsonValue, kind: Fact['kind'] = 'fact'): Fact {
  return { key, kind, summary: renderRecord(null, text), text, value, source };
}

function depNames(obj: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(obj)) return out;
  for (const [k, v] of Object.entries(obj)) out[k] = typeof v === 'string' ? v : '';
  return out;
}

interface FrameworkHit {
  name: string;
  package: string;
  version: string;
}

function frameworksFrom(deps: Record<string, string>, map: Readonly<Record<string, string>>): FrameworkHit[] {
  return Object.entries(map)
    .filter(([pkg]) => pkg in deps)
    .map(([pkg, name]) => ({ name, package: pkg, version: versionText(deps[pkg] ?? '') }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const at = (dir: string) => `@${dir}`;

// ---------------------------------------------------------------------------
// Node.js
// ---------------------------------------------------------------------------

const NODE_FRAMEWORKS: Readonly<Record<string, string>> = {
  next: 'Next.js',
  react: 'React',
  vue: 'Vue',
  nuxt: 'Nuxt',
  svelte: 'Svelte',
  '@sveltejs/kit': 'SvelteKit',
  '@angular/core': 'Angular',
  'solid-js': 'Solid',
  astro: 'Astro',
  '@remix-run/react': 'Remix',
  express: 'Express',
  fastify: 'Fastify',
  hono: 'Hono',
  koa: 'Koa',
  '@nestjs/core': 'NestJS',
  vite: 'Vite',
  electron: 'Electron',
  'react-native': 'React Native',
  expo: 'Expo',
  tailwindcss: 'Tailwind CSS',
  vitest: 'Vitest',
  jest: 'Jest',
  '@playwright/test': 'Playwright',
  prisma: 'Prisma',
  'drizzle-orm': 'Drizzle ORM',
};

const LOCKFILES: Readonly<Record<string, string>> = {
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'bun.lockb': 'bun',
  'bun.lock': 'bun',
};

const NODE_FILES = new Set(['package.json', 'tsconfig.json', '.nvmrc', '.node-version', ...Object.keys(LOCKFILES)]);

export const nodeDetector: Detector = {
  id: 'node',
  version: 2,
  matches: (rel) => NODE_FILES.has(baseOf(rel)),
  tracking: (rel) => (baseOf(rel) in LOCKFILES || baseOf(rel) === 'tsconfig.json' ? 'presence' : 'content'),
  detect(rel, content) {
    const name = baseOf(rel);
    const dir = dirOf(rel);
    const manager = LOCKFILES[name];
    if (manager !== undefined) {
      return [fact(`node.lockfile@${rel}`, rel, rec('{manager} lockfile present ({file})', { manager, file: rel }), { manager, file: name })];
    }
    if (name === 'tsconfig.json') {
      return [fact(`node.tsconfig@${rel}`, rel, rec('TypeScript config present ({file})', { file: rel }), { present: true })];
    }
    if (name === '.nvmrc' || name === '.node-version') {
      const version = versionText(content.trim().split(/\s+/)[0] ?? '');
      return [fact(`node.versionFile@${rel}`, rel, rec('Node version pinned to {version} ({file})', { version, file: rel }), { version })];
    }

    const pkg = parseJson(rel, content);
    if (!isRecord(pkg)) throw new UnparseableError(`${rel} is not a JSON object`);
    const facts: Fact[] = [];
    const pkgName = stringOrUndefined(pkg.name) ?? null;
    facts.push(
      fact(`node.package${at(dir)}`, rel, pkgName === null ? rec('Node package (unnamed) in {dir}', { dir }) : rec('Node package {name} in {dir}', { name: pkgName, dir }), {
        name: pkgName,
        private: pkg.private === true,
      }),
    );
    const engines = isRecord(pkg.engines) ? versionText(stringOrUndefined(pkg.engines.node) ?? '') : '';
    if (engines !== '') {
      facts.push(fact(`node.engine${at(dir)}`, rel, rec('Node engine {version} ({file})', { version: engines, file: rel }), { node: engines }));
    }
    const pm = packageManagerText(stringOrUndefined(pkg.packageManager) ?? '');
    if (pm !== undefined) {
      const manager = pm.version === null ? pm.name : `${pm.name}@${pm.version}`;
      facts.push(fact(`node.packageManager${at(dir)}`, rel, rec('Package manager {manager} ({file})', { manager, file: rel }), { ...pm }));
    }
    const ws = Array.isArray(pkg.workspaces)
      ? pkg.workspaces
      : isRecord(pkg.workspaces) && Array.isArray(pkg.workspaces.packages)
        ? pkg.workspaces.packages
        : undefined;
    if (ws !== undefined) {
      const patterns = ws.filter((x): x is string => typeof x === 'string');
      facts.push(fact(`node.workspaces${at(dir)}`, rel, rec('Workspaces: {patterns}', { patterns: patterns.join(', ') }), { patterns }));
    }
    const deps = { ...depNames(pkg.devDependencies), ...depNames(pkg.dependencies) };
    const frameworks = frameworksFrom(deps, NODE_FRAMEWORKS);
    if (frameworks.length > 0) {
      facts.push(
        fact(
          `node.frameworks${at(dir)}`,
          rel,
          rec('Frameworks in {dir}: {names}', { dir, names: frameworks.map((f) => f.name).join(', ') }),
          frameworks as unknown as JsonValue,
        ),
      );
    }
    if ('typescript' in deps) {
      const version = versionText(deps.typescript ?? '');
      facts.push(fact(`node.typescript${at(dir)}`, rel, rec('TypeScript {version} in {dir}', { version, dir }), { version }));
    }
    if (isRecord(pkg.scripts)) {
      const names = Object.keys(pkg.scripts).sort();
      if (names.length > 0) {
        facts.push(
          fact(
            `node.scripts${at(dir)}`,
            rel,
            rec('npm scripts in {dir}: {names} (names only, never executed)', { dir, names: names.join(', ') }),
            { names },
            'observation',
          ),
        );
      }
    }
    return facts;
  },
};

// ---------------------------------------------------------------------------
// PHP
// ---------------------------------------------------------------------------

const PHP_FRAMEWORKS: Readonly<Record<string, string>> = {
  'laravel/framework': 'Laravel',
  'symfony/framework-bundle': 'Symfony',
  'slim/slim': 'Slim',
  'cakephp/cakephp': 'CakePHP',
  'yiisoft/yii2': 'Yii',
  'phpunit/phpunit': 'PHPUnit',
  'pestphp/pest': 'Pest',
};

export const phpDetector: Detector = {
  id: 'php',
  version: 2,
  matches: (rel) => baseOf(rel) === 'composer.json' || baseOf(rel) === 'composer.lock',
  tracking: (rel) => (baseOf(rel) === 'composer.lock' ? 'presence' : 'content'),
  detect(rel, content) {
    const dir = dirOf(rel);
    if (baseOf(rel) === 'composer.lock') {
      return [fact(`php.lockfile@${rel}`, rel, rec('Composer lockfile present ({file})', { file: rel }), { manager: 'composer' })];
    }
    const doc = parseJson(rel, content);
    if (!isRecord(doc)) throw new UnparseableError(`${rel} is not a JSON object`);
    const facts: Fact[] = [];
    const name = stringOrUndefined(doc.name) ?? null;
    facts.push(fact(`php.package${at(dir)}`, rel, name === null ? rec('Composer package (unnamed) in {dir}', { dir }) : rec('Composer package {name} in {dir}', { name, dir }), { name }));
    const require = depNames(doc.require);
    const deps = { ...depNames(doc['require-dev']), ...require };
    const php = versionText(require.php ?? '');
    if (php !== '') facts.push(fact(`php.version${at(dir)}`, rel, rec('PHP {version} ({file})', { version: php, file: rel }), { constraint: php }));
    const frameworks = frameworksFrom(deps, PHP_FRAMEWORKS);
    if (frameworks.length > 0) {
      facts.push(
        fact(
          `php.frameworks${at(dir)}`,
          rel,
          rec('PHP frameworks in {dir}: {names}', { dir, names: frameworks.map((f) => f.name).join(', ') }),
          frameworks as unknown as JsonValue,
        ),
      );
    }
    return facts;
  },
};

// ---------------------------------------------------------------------------
// Dart / Flutter
// ---------------------------------------------------------------------------

export const flutterDetector: Detector = {
  id: 'flutter',
  version: 2,
  matches: (rel) => baseOf(rel) === 'pubspec.yaml',
  tracking: () => 'content',
  detect(rel, content) {
    const dir = dirOf(rel);
    const doc = parseYamlDoc(rel, content);
    if (!isRecord(doc)) throw new UnparseableError(`${rel} is not a YAML mapping`);
    const facts: Fact[] = [];
    const name = stringOrUndefined(doc.name) ?? null;
    facts.push(fact(`dart.package${at(dir)}`, rel, name === null ? rec('Dart package (unnamed) in {dir}', { dir }) : rec('Dart package {name} in {dir}', { name, dir }), { name }));
    const sdk = isRecord(doc.environment) ? versionText(stringOrUndefined(doc.environment.sdk) ?? '') : '';
    if (sdk !== '') facts.push(fact(`dart.sdk${at(dir)}`, rel, rec('Dart SDK {version} ({file})', { version: sdk, file: rel }), { constraint: sdk }));
    if (isRecord(doc.dependencies) && 'flutter' in doc.dependencies) {
      facts.push(fact(`flutter.app${at(dir)}`, rel, rec('Flutter project in {dir}', { dir }), { flutter: true }));
    }
    return facts;
  },
};

// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------

const PYTHON_FRAMEWORKS: Readonly<Record<string, string>> = {
  django: 'Django',
  fastapi: 'FastAPI',
  flask: 'Flask',
  starlette: 'Starlette',
  pytest: 'pytest',
  sqlalchemy: 'SQLAlchemy',
  pydantic: 'Pydantic',
};

/** Extracts the distribution name from a PEP 508 requirement; never stores the rest (URLs may hold tokens). */
function requirementName(line: string): string | undefined {
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line.trim());
  return m?.[1]?.toLowerCase().replace(/_/g, '-');
}

function pythonFrameworks(names: Iterable<string>): FrameworkHit[] {
  const deps: Record<string, string> = {};
  for (const n of names) deps[n] = '';
  return frameworksFrom(deps, PYTHON_FRAMEWORKS).map(({ name, package: p }) => ({ name, package: p, version: '' }));
}

export const pythonDetector: Detector = {
  id: 'python',
  version: 2,
  matches: (rel) => baseOf(rel) === 'pyproject.toml' || baseOf(rel) === 'requirements.txt',
  tracking: () => 'content',
  detect(rel, content) {
    const dir = dirOf(rel);
    if (baseOf(rel) === 'requirements.txt') {
      const names = content
        .split(/\r?\n/)
        .map((l) => l.replace(/#.*/, '').trim())
        .filter((l) => l !== '' && !l.startsWith('-'))
        .map(requirementName)
        .filter((n): n is string => n !== undefined);
      const frameworks = pythonFrameworks(names);
      return [
        fact(
          `python.requirements@${rel}`,
          rel,
          frameworks.length
            ? rec('Python requirements ({count} packages): {names}', { count: names.length, names: frameworks.map((f) => f.name).join(', ') })
            : rec('Python requirements ({count} packages)', { count: names.length }),
          { packageCount: names.length, frameworks: frameworks.map((f) => f.name) },
        ),
      ];
    }
    let doc: unknown;
    try {
      doc = parseToml(content);
    } catch {
      throw new UnparseableError(`${rel} is not valid TOML`);
    }
    if (!isRecord(doc)) throw new UnparseableError(`${rel} is not a TOML table`);
    const project = isRecord(doc.project) ? doc.project : {};
    const poetry = isRecord(doc.tool) && isRecord(doc.tool.poetry) ? doc.tool.poetry : {};
    const facts: Fact[] = [];
    const name = stringOrUndefined(project.name) ?? stringOrUndefined(poetry.name) ?? null;
    facts.push(fact(`python.project${at(dir)}`, rel, name === null ? rec('Python project (unnamed) in {dir}', { dir }) : rec('Python project {name} in {dir}', { name, dir }), { name }));
    const poetryDeps = isRecord(poetry.dependencies) ? poetry.dependencies : {};
    const requires = versionText(stringOrUndefined(project['requires-python']) ?? stringOrUndefined(poetryDeps.python) ?? '');
    if (requires !== '') {
      facts.push(fact(`python.requires${at(dir)}`, rel, rec('Python {version} ({file})', { version: requires, file: rel }), { constraint: requires }));
    }
    const backend = isRecord(doc['build-system']) ? stringOrUndefined(doc['build-system']['build-backend']) : undefined;
    if (backend !== undefined) {
      facts.push(fact(`python.buildBackend${at(dir)}`, rel, rec('Build backend {backend} ({file})', { backend, file: rel }), { backend }));
    }
    const names = new Set<string>();
    if (Array.isArray(project.dependencies)) {
      for (const d of project.dependencies) {
        const n = typeof d === 'string' ? requirementName(d) : undefined;
        if (n !== undefined) names.add(n);
      }
    }
    for (const k of Object.keys(poetryDeps)) names.add(k.toLowerCase());
    const frameworks = pythonFrameworks(names);
    if (frameworks.length > 0) {
      facts.push(
        fact(
          `python.frameworks${at(dir)}`,
          rel,
          rec('Python frameworks in {dir}: {names}', { dir, names: frameworks.map((f) => f.name).join(', ') }),
          frameworks.map((f) => f.name),
        ),
      );
    }
    return facts;
  },
};

// ---------------------------------------------------------------------------
// Docker
// ---------------------------------------------------------------------------

const isDockerfile = (name: string) => /^Dockerfile(\..+)?$/i.test(name) || /\.Dockerfile$/i.test(name);
const isCompose = (name: string) => /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/i.test(name);

export const dockerDetector: Detector = {
  id: 'docker',
  version: 2,
  matches: (rel) => isDockerfile(baseOf(rel)) || isCompose(baseOf(rel)),
  tracking: () => 'content',
  detect(rel, content) {
    if (isDockerfile(baseOf(rel))) {
      // `FROM base AS deps` names a stage: later `FROM base` lines refer to it, not to an image.
      const stages = new Set<string>();
      const images: string[] = [];
      for (const line of content.split(/\r?\n/)) {
        const m = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
        if (!m) continue;
        const image = m[1]!;
        if (!stages.has(image.toLowerCase()) && !images.includes(image)) images.push(image);
        if (m[2] !== undefined) stages.add(m[2].toLowerCase());
      }
      return [
        fact(`docker.dockerfile@${rel}`, rel, images.length > 0 ? rec('Dockerfile {file}: {images}', { file: rel, images: images.join(', ') }) : rec('Dockerfile {file}: no FROM line', { file: rel }), {
          baseImages: images,
        }),
      ];
    }
    const doc = parseYamlDoc(rel, content);
    // Only service names are stored: environment values can contain secrets.
    const services = isRecord(doc) && isRecord(doc.services) ? Object.keys(doc.services).sort() : [];
    return [fact(`docker.compose@${rel}`, rel, rec('Compose file {file}: {services}', { file: rel, services: services.join(', ') }), { services })];
  },
};

// ---------------------------------------------------------------------------
// Docs and agent instruction files (untrusted text: stored as observations only)
// ---------------------------------------------------------------------------

const AGENT_FILES = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']);
const isReadme = (name: string) => /^readme(\.(md|markdown|txt|rst))?$/i.test(name);

function firstHeading(content: string): string | null {
  for (const line of content.split(/\r?\n/)) {
    const t = line.trim();
    if (t === '') continue;
    return t.replace(/^#+\s*/, '').slice(0, 120);
  }
  return null;
}

export const docsDetector: Detector = {
  id: 'docs',
  version: 1,
  matches: (rel) => isReadme(baseOf(rel)) || AGENT_FILES.has(baseOf(rel)),
  tracking: () => 'content',
  detect(rel, content) {
    const name = baseOf(rel);
    const title = firstHeading(content);
    if (AGENT_FILES.has(name)) {
      return [
        fact(
          `agents.instructions@${rel}`,
          rel,
          rec('Agent instruction file {file} (untrusted text, not imported as rules)', { file: rel }),
          { file: name, title, untrusted: true },
          'observation',
        ),
      ];
    }
    return [fact(`docs.readme@${rel}`, rel, title ? rec('README {file}: {title}', { file: rel, title }) : rec('README {file}', { file: rel }), { title }, 'observation')];
  },
};

// ---------------------------------------------------------------------------
// CI
// ---------------------------------------------------------------------------

export const ciDetector: Detector = {
  id: 'ci',
  version: 1,
  matches: (rel) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(rel),
  tracking: () => 'content',
  detect(rel, content) {
    const doc = parseYamlDoc(rel, content);
    const name = isRecord(doc) ? (stringOrUndefined(doc.name) ?? null) : null;
    return [fact(`ci.workflow@${rel}`, rel, rec('GitHub Actions workflow {name}', { name: name ?? baseOf(rel) }), { name, provider: 'github-actions' })];
  },
};

export const DETECTORS: readonly Detector[] = [
  nodeDetector,
  phpDetector,
  flutterDetector,
  pythonDetector,
  dockerDetector,
  docsDetector,
  ciDetector,
];
