import type { Command } from 'commander';
import { watchCode, watchUpdates } from '@projectbrain/core';
import { approve, reject } from '@projectbrain/core/trusted';
import { DEFAULT_UI_PORT, newSignInToken, startUiServer, type UiApprovals } from '@projectbrain/web';
import { PbError } from '@projectbrain/shared';
import { intOption } from '../common.js';
import { tx } from '../i18n.js';
import type { Io } from '../io.js';
import { CLI_BIN } from './agents.js';

/** The person who approves in the dashboard; recorded with the `ui-session` channel. */
const UI_ACTOR = 'ui:user';

/** Serves the dashboard until the person stops it. Shared by `ui` and the end of `setup`. */
export async function runDashboard(io: Io, opts: { port: number; readOnly?: boolean; open: boolean }, version: string, waitForStop: () => Promise<void>): Promise<void> {
  // Approvals need the same bar as `review approve`: a person at an interactive terminal.
  // An agent runs this without one and gets a read-only dashboard.
  const interactive = io.prompter.isInteractive();
  let approvals: UiApprovals | undefined;
  if (interactive && !opts.readOnly) {
    approvals = {
      signInToken: newSignInToken(),
      approve: (ctx, id, code, shown) => approve(ctx, id, { channel: 'ui-session', code, actor: UI_ACTOR }, shown),
      reject: (ctx, id, reason, code) => reject(ctx, id, reason, { channel: 'ui-session', code, actor: UI_ACTOR }),
    };
  }
  let ui: Awaited<ReturnType<typeof startUiServer>>;
  try {
    ui = await startUiServer({ port: opts.port, approvals, version, outdated: watchCode(CLI_BIN).outdated, updates: watchUpdates(version) });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'EADDRINUSE') throw new PbError('VALIDATION', tx('port {port} is already in use; is the dashboard already running? Try --port <another>.', { port: opts.port }));
    throw err;
  }
  if (approvals === undefined) {
    const why = opts.readOnly ? '--read-only' : tx('not started from an interactive terminal');
    io.out(`${tx('ProjectBrain dashboard: {url}', { url: ui.url })}\n${tx('Read-only ({why}), reachable only from this computer. Press Ctrl+C to stop.', { why })}\n`);
  } else {
    // The sign-in link exists only here and in the browser it opens; it works once and is
    // never written to disk.
    const link = `${ui.url}session/${approvals.signInToken}`;
    const opened = opts.open && io.openUrl !== undefined && io.openUrl(link);
    io.out(
      `${tx('ProjectBrain dashboard: {url}', { url: ui.url })}\n` +
        (opened
          ? `${tx('Opened in your browser, signed in: you can approve and reject there.')}\n` +
            `${tx('If no browser opened, use this one-time link (do not share it):')}\n  ${link}\n`
          : `${tx('Open this one-time sign-in link in your browser to approve and reject there (do not share it):')}\n  ${link}\n`) +
        `${tx('Reachable only from this computer. Press Ctrl+C to stop.')}\n`,
    );
  }
  await waitForStop();
  await ui.close();
}

export function registerUiCommand(program: Command, io: Io, waitForStop: () => Promise<void>): void {
  program
    .command('ui')
    .description(
      `dashboard of every registered project at http://127.0.0.1:${DEFAULT_UI_PORT}; started by a person in a terminal, it opens a signed-in browser where approvals can be made`,
    )
    .option('--port <n>', 'port on 127.0.0.1', intOption(1, 65535), DEFAULT_UI_PORT)
    .option('--read-only', 'never approve in the browser, even when started from an interactive terminal')
    .option('--no-open', 'do not open the browser; print the one-time sign-in link instead')
    .action((opts: { port: number; readOnly?: boolean; open: boolean }) => runDashboard(io, opts, program.version() ?? '', waitForStop));
}
