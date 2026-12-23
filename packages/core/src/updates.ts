import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { projectbrainHome, replaceFile } from './registry.js';
import { readSettingsOrDefaults, type Updates } from './settings.js';

/**
 * Whether a newer ProjectBrain is on npm. This is the only place where ProjectBrain uses the
 * network, and it does so only after the person said yes (setting `updates`): one request for the
 * package's version numbers, at most once a day, that carries nothing about the person or their
 * projects. Nothing is ever downloaded or installed.
 */

export const PACKAGE = '@canozkanozarpaci/projectbrain';
export const UPDATE_COMMAND = `npm install -g ${PACKAGE}@latest`;
export const RELEASES_URL = 'https://github.com/aycanozarpaci/projectbrain/releases';
/** Answers with the names npm keeps for versions, such as {"latest":"1.1.0"}. */
export const VERSION_URL = `https://registry.npmjs.org/-/package/${PACKAGE.replace('/', '%2f')}/dist-tags`;
const DAY_MS = 24 * 3600_000;
const TIMEOUT_MS = 5000;

/** Plain releases only: the answer comes from outside and is shown on a page, so nothing else gets through. */
const Version = z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/);
const AnswerSchema = z.object({ latest: Version });
const LookSchema = z.object({
  format: z.literal('projectbrain-updates'),
  version: z.literal(1),
  /** When npm was last asked, also when it did not answer. */
  at: z.iso.datetime(),
  answered: z.boolean(),
  latest: Version.nullable(),
});
type Look = z.infer<typeof LookSchema>;

export interface UpdateState {
  /** The person's choice; null while they have not been asked. */
  allowed: Updates | null;
  /** A version newer than the running one; null when there is none, or none is known. */
  newer: string | null;
  /** The last time npm was asked, and whether it answered. */
  lookedAt: string | null;
  answered: boolean;
}

export interface UpdateWatch {
  /** The version that runs now. */
  current: string;
  /** What is known already; never waits for the network. */
  state(): UpdateState;
  /** Asks npm if the person allowed it and the last time is a day ago. Never fails. */
  look(): Promise<void>;
}

/** Whether version `a` is higher than `b`; both are plain x.y.z, anything else is never newer. */
export function isNewer(a: string, b: string): boolean {
  if (!Version.safeParse(a).success || !Version.safeParse(b).success) return false;
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  const i = x.findIndex((n, k) => n !== y[k]);
  return i !== -1 && x[i]! > y[i]!;
}

export const updatesFile = (home = projectbrainHome()): string => join(home, 'updates.json');

export function watchUpdates(current: string, opts: { home?: string; fetch?: typeof fetch; now?: () => number } = {}): UpdateWatch {
  const home = opts.home ?? projectbrainHome();
  const now = opts.now ?? Date.now;
  let running: Promise<void> | null = null;
  /** Kept here too, so that a folder that cannot be written does not mean asking at every page. */
  let latest: Look | null = null;

  const last = (): Look | null => {
    try {
      const saved = LookSchema.parse(JSON.parse(readFileSync(updatesFile(home), 'utf8')));
      return latest !== null && latest.at > saved.at ? latest : saved;
    } catch {
      return latest;
    }
  };
  const allowed = () => readSettingsOrDefaults(home).updates ?? null;

  async function ask(): Promise<void> {
    const before = last();
    let found: string | null = null;
    try {
      const res = await (opts.fetch ?? fetch)(VERSION_URL, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) found = AnswerSchema.parse(await res.json()).latest;
    } catch {
      // Offline, blocked or a strange answer: the next look is tomorrow.
    }
    latest = { format: 'projectbrain-updates', version: 1, at: new Date(now()).toISOString(), answered: found !== null, latest: found ?? before?.latest ?? null };
    try {
      replaceFile(updatesFile(home), `${JSON.stringify(latest, null, 2)}\n`);
    } catch {
      // Remembered in this process only.
    }
  }

  return {
    current,
    state() {
      const choice = allowed();
      const seen = last();
      const known = seen?.latest ?? null;
      return { allowed: choice, newer: choice === 'on' && known !== null && isNewer(known, current) ? known : null, lookedAt: seen?.at ?? null, answered: seen?.answered ?? false };
    },
    look() {
      if (running !== null) return running;
      if (allowed() !== 'on') return Promise.resolve();
      const seen = last();
      const age = seen === null ? Infinity : now() - Date.parse(seen.at);
      // A time in the future comes from a clock that was wrong; it must not silence this for years.
      if (age >= 0 && age < DAY_MS) return Promise.resolve();
      running = ask().finally(() => {
        running = null;
      });
      return running;
    },
  };
}
