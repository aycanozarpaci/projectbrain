import { and, eq, inArray, like } from 'drizzle-orm';
import { tables, type Executor } from '@projectbrain/db';
import type { StackSummary } from '@projectbrain/shared';
import { isRecord } from './util.js';

const PM_NAMES: Readonly<Record<string, string>> = { pnpm: 'pnpm', yarn: 'Yarn', npm: 'npm', bun: 'Bun', composer: 'Composer' };

/** Builds a human summary of the detected stack from live discovery facts. */
export function summarizeStack(exec: Executor, projectId: number): StackSummary {
  const me = tables.memoryEntries;
  const rows = exec
    .select({ key: me.factKey, value: me.value })
    .from(me)
    .where(and(eq(me.projectId, projectId), like(me.provenance, 'discovery:%'), inArray(me.lifecycleStatus, ['active', 'stale'])))
    .all();

  const languages = new Set<string>();
  const frameworks = new Set<string>();
  const packageManagers = new Set<string>();
  const tools = new Set<string>();
  let hasTypeScript = false;
  let hasNode = false;

  for (const row of rows) {
    const key = row.key ?? '';
    const kind = key.split('@')[0] ?? '';
    let value: unknown = null;
    try {
      value = row.value === null ? null : JSON.parse(row.value);
    } catch {
      value = null;
    }
    const addFrameworkList = () => {
      if (Array.isArray(value)) {
        for (const f of value) {
          if (typeof f === 'string') frameworks.add(f);
          else if (isRecord(f) && typeof f.name === 'string') frameworks.add(f.name);
        }
      }
    };

    switch (kind) {
      case 'node.package':
        hasNode = true;
        break;
      case 'node.typescript':
      case 'node.tsconfig':
        hasTypeScript = true;
        break;
      case 'node.frameworks':
      case 'php.frameworks':
      case 'python.frameworks':
        addFrameworkList();
        break;
      case 'python.requirements':
        languages.add('Python');
        if (isRecord(value) && Array.isArray(value.frameworks)) {
          for (const f of value.frameworks) if (typeof f === 'string') frameworks.add(f);
        }
        break;
      case 'node.packageManager':
      case 'node.lockfile':
      case 'php.lockfile': {
        const name = isRecord(value) ? (typeof value.name === 'string' ? value.name : value.manager) : undefined;
        if (typeof name === 'string') packageManagers.add(PM_NAMES[name] ?? name);
        break;
      }
      case 'php.package':
        languages.add('PHP');
        packageManagers.add('Composer');
        break;
      case 'dart.package':
        languages.add('Dart');
        break;
      case 'flutter.app':
        frameworks.add('Flutter');
        break;
      case 'python.project':
        languages.add('Python');
        break;
      case 'docker.dockerfile':
        tools.add('Docker');
        break;
      case 'docker.compose':
        tools.add('Docker Compose');
        break;
      case 'ci.workflow':
        tools.add('GitHub Actions');
        break;
      case 'git.repository':
        tools.add('Git');
        break;
      default:
        break;
    }
  }
  if (hasTypeScript) languages.add('TypeScript');
  else if (hasNode) languages.add('JavaScript');
  if (hasNode) languages.add('Node.js');

  const sorted = (s: Set<string>) => [...s].sort((a, b) => a.localeCompare(b));
  return {
    languages: sorted(languages),
    frameworks: sorted(frameworks),
    packageManagers: sorted(packageManagers),
    tools: sorted(tools),
  };
}
