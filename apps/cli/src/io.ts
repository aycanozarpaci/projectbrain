import { createInterface } from 'node:readline/promises';
import { readSettingsOrDefaults, type Language } from '@projectbrain/core';
import { agentTools, type AgentTools } from './agent-tools.js';
import { colorFor } from './color.js';
import { openInBrowser } from './open-browser.js';

/** Asks the human something on an interactive terminal. */
export interface Prompter {
  /** True only when both stdin and stdout are a TTY. */
  isInteractive(): boolean;
  ask(question: string): Promise<string>;
}

export interface Io {
  cwd: string;
  out(text: string): void;
  err(text: string): void;
  prompter: Prompter;
  /** Opens a URL in the default browser; absent in tests, where nothing is opened. */
  openUrl?: (url: string) => boolean;
  /** Installed coding agents and Claude Code's own command; absent in tests, where neither is touched. */
  agentTools?: AgentTools;
  /** Language for people at the terminal (the `language` setting); English when absent, as in tests. */
  language?: Language;
  /** Colours on the terminal the person reads (stderr); off when absent, as in tests. */
  color?: boolean;
  /** Width of that terminal in cells, as it is now. */
  readonly columns?: number;
  /** Its height in lines. */
  readonly rows?: number;
}

export function ttyPrompter(): Prompter {
  return {
    isInteractive: () => process.stdin.isTTY === true && process.stdout.isTTY === true,
    async ask(question) {
      const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
  };
}

export function processIo(): Io {
  return {
    cwd: process.cwd(),
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    prompter: ttyPrompter(),
    openUrl: openInBrowser,
    agentTools,
    language: readSettingsOrDefaults().language ?? 'en',
    color: colorFor(process.stderr) && colorFor(process.stdout),
    get columns() {
      return process.stderr.columns ?? process.stdout.columns ?? 80;
    },
    get rows() {
      return process.stderr.rows ?? process.stdout.rows ?? 24;
    },
  };
}
