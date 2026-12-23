import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main } from '../src/main.js';
import type { Io, Prompter } from '../src/io.js';

export const BIN = fileURLToPath(new URL('../dist/bin.js', import.meta.url));

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** A prompter that behaves like a human at a terminal, typing the given answers. */
export function scriptedPrompter(answers: Array<string | ((question: string) => string)>): Prompter & { questions: string[] } {
  const questions: string[] = [];
  return {
    questions,
    isInteractive: () => true,
    async ask(q) {
      questions.push(q);
      const next = answers.shift();
      if (next === undefined) throw new Error(`unexpected prompt: ${q}`);
      return typeof next === 'function' ? next(q) : next;
    },
  };
}

export const nonInteractive: Prompter = {
  isInteractive: () => false,
  ask: async () => {
    throw new Error('must not prompt');
  },
};

/** Runs the CLI in-process. */
export async function run(cwd: string, args: string[], prompter: Prompter = nonInteractive, more: Partial<Io> = {}): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  const io: Io = { cwd, out: (t) => (stdout += t), err: (t) => (stderr += t), prompter, ...more };
  const code = await main(args, io);
  return { code, stdout, stderr };
}

/** Runs the built CLI as a real process with piped (non-TTY) stdio. */
export function spawnCli(cwd: string, args: string[], input = ''): RunResult {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, input, encoding: 'utf8' });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}
