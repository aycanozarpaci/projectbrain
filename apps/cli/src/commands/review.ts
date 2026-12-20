import type { Command } from 'commander';
import { getApproval, listApprovals, requestMissingReviews, type ProjectContext } from '@projectbrain/core';
import { approve, archive, reject } from '@projectbrain/core/trusted';
import { APPROVAL_STATUSES, parseRef, type ApprovalView } from '@projectbrain/shared';
import { emit } from '../common.js';
import { paint, type Paint } from '../color.js';
import { formatApprovalDetail, formatApprovalResult, formatApprovals } from '../format-entities.js';
import { translateText, tx } from '../i18n.js';
import type { Io } from '../io.js';
import { approvalCard, choicePrompt } from '../review-card.js';
import { confirmHuman, DEFAULT_ACTOR, refId, withCommon, withProject } from './shared-options.js';

/**
 * Files review requests for tasks that wait in review with nobody asked (moved there before every
 * review filed one), and says so on stderr so JSON output stays clean.
 */
function askMissingReviews(io: Io, ctx: ProjectContext): void {
  const filed = requestMissingReviews(ctx, DEFAULT_ACTOR);
  if (filed.length > 0) io.err(`${tx('Asked you to review {list}: they were waiting in review with nobody asked.', { list: filed.join(', ') })}\n`);
}

type Choice = { ref: string; id: number; decision: 'approve' } | { ref: string; id: number; decision: 'reject'; reason: string };

/** One line per decision, shown before the single confirmation code. */
function choiceLines(choices: Choice[], c: Paint = paint(false)): string[] {
  const verb = { approve: tx('approve'), reject: tx('reject') };
  const width = Math.max(verb.approve.length, verb.reject.length);
  const tone = { approve: c.green, reject: c.red };
  return choices.map((x) => `  ${tone[x.decision](verb[x.decision].padEnd(width))} ${x.ref}${x.decision === 'reject' ? `: ${x.reason}` : ''}`);
}

/** Applies every decision with the one confirmation the person gave for all of them. */
function applyAll(io: Io, ctx: ProjectContext, choices: Choice[], confirmation: Parameters<typeof approve>[2], json?: boolean): void {
  const results: ApprovalView[] = [];
  const failures: string[] = [];
  let firstError: unknown;
  for (const c of choices) {
    try {
      results.push(c.decision === 'approve' ? approve(ctx, c.id, confirmation) : reject(ctx, c.id, c.reason, confirmation));
    } catch (err) {
      firstError ??= err;
      failures.push(tx('{ref} was not changed: {reason}', { ref: c.ref, reason: translateText(err instanceof Error ? err.message : String(err)) }));
    }
  }
  // Nothing changed at all: fail like the single-request commands do, with the same error.
  if (results.length === 0 && firstError !== undefined) throw firstError;
  if (json) io.out(`${JSON.stringify({ resolved: results, failed: failures }, null, 2)}\n`);
  else {
    for (const r of results) io.out(formatApprovalResult(r));
    for (const f of failures) io.err(`${f}\n`);
  }
}

/**
 * `projectbrain review` in an interactive terminal: every pending request in turn, a = approve,
 * r = reject (asks for a reason), s = skip, q = stop; then one confirmation code for all choices.
 */
async function walkThrough(io: Io, ctx: ProjectContext, pending: ApprovalView[]): Promise<void> {
  const c = paint(io.color);
  io.err(`${c.bold(pending.length === 1 ? tx('1 request waits for you.') : tx('{n} requests wait for you.', { n: pending.length }))}\n`);
  const choices: Choice[] = [];
  for (const [index, a] of pending.entries()) {
    const id = parseRef(a.ref, 'approval').id;
    io.err(`\n${approvalCard(getApproval(ctx, id), index + 1, pending.length, c).join('\n')}\n`);
    let answer = '';
    while (!['a', 'r', 's', 'q'].includes(answer)) {
      answer = (await io.prompter.ask(choicePrompt(c))).trim().toLowerCase().slice(0, 1);
    }
    if (answer === 'q') break;
    if (answer === 'a') choices.push({ ref: a.ref, id, decision: 'approve' });
    if (answer === 'r') {
      const reason = (await io.prompter.ask(`${tx('Why is {ref} rejected?', { ref: a.ref })} `)).trim();
      if (reason === '') io.err(`${tx('No reason given; {ref} is skipped.', { ref: a.ref })}\n`);
      else choices.push({ ref: a.ref, id, decision: 'reject', reason });
    }
  }
  if (choices.length === 0) {
    io.out(`${tx('Nothing was changed.')}\n`);
    return;
  }
  const what = choices.length === 1 ? tx('apply this decision') : tx('apply these {n} decisions', { n: choices.length });
  const confirmation = await confirmHuman(io, ['', c.bold(tx('You chose:')), ...choiceLines(choices, c)], what);
  applyAll(io, ctx, choices, confirmation);
}

/** Human review of proposals. Resolving anything requires an interactive terminal. */
export function registerReviewCommands(program: Command, io: Io): void {
  const review = program.command('review').description('review proposals that wait for human approval; in a terminal, goes through them one by one');

  // The default: a person at a terminal is walked through the pending requests; scripts, agents
  // and --json get the list, as with `review list`.
  withCommon(review.command('walk', { isDefault: true }).description('go through pending requests one by one and decide them with one confirmation code (the default)'), {
    actor: false,
  })
    .option('--all', 'with --json or without a terminal: include approved and rejected requests')
    .action((opts: { json?: boolean; all?: boolean }) =>
      withProject(io, async (ctx) => {
        askMissingReviews(io, ctx);
        if (opts.json || opts.all || !io.prompter.isInteractive()) {
          emit(io, opts.json, listApprovals(ctx, opts.all ? APPROVAL_STATUSES : ['pending']), formatApprovals);
          return;
        }
        const pending = listApprovals(ctx, ['pending']);
        if (pending.length === 0) io.out(`${tx('Nothing waits for your approval.')}\n`);
        else await walkThrough(io, ctx, pending);
      }),
    );

  withCommon(review.command('list').description('list pending approval requests'), { actor: false })
    .option('--all', 'include approved and rejected requests')
    .action((opts: { json?: boolean; all?: boolean }) =>
      withProject(io, (ctx) => {
        askMissingReviews(io, ctx);
        emit(io, opts.json, listApprovals(ctx, opts.all ? APPROVAL_STATUSES : ['pending']), formatApprovals);
      }),
    );

  withCommon(review.command('show').description('show a request and the proposal behind it').argument('<approval>', 'e.g. A-1'), {
    actor: false,
  }).action((ref: string, opts: { json?: boolean }) =>
    withProject(io, (ctx) => emit(io, opts.json, getApproval(ctx, refId(ref, 'approval')), formatApprovalDetail)),
  );

  withCommon(
    review
      .command('approve')
      .description('approve one or more proposals with one confirmation code (interactive terminal required)')
      .argument('<approvals...>', 'e.g. A-1, or A-1 A-2 A-3'),
    { actor: false },
  ).action((refs: string[], opts: { json?: boolean }) =>
    withProject(io, async (ctx) => {
      const choices: Choice[] = [...new Set(refs.map((r) => r.toUpperCase()))].map((r) => ({ ref: r, id: refId(r, 'approval'), decision: 'approve' }));
      if (choices.length === 1) {
        const detail = getApproval(ctx, choices[0]!.id);
        const confirmation = await confirmHuman(io, approvalCard(detail, 1, 1, paint(io.color)), tx('approve {ref}', { ref: detail.approval.ref }));
        emit(io, opts.json, approve(ctx, choices[0]!.id, confirmation), formatApprovalResult);
        return;
      }
      const details = choices.flatMap((c, i) => approvalCard(getApproval(ctx, c.id), i + 1, choices.length, paint(io.color)));
      const confirmation = await confirmHuman(io, details, tx('approve {ref}', { ref: choices.map((c) => c.ref).join(', ') }));
      applyAll(io, ctx, choices, confirmation, opts.json);
    }),
  );

  withCommon(
    review
      .command('reject')
      .description('reject one or more proposals with one confirmation code (interactive terminal required)')
      .argument('<approvals...>', 'e.g. A-1, or A-1 A-2')
      .requiredOption('--reason <text>', 'why they are rejected'),
    { actor: false },
  ).action((refs: string[], opts: { json?: boolean; reason: string }) =>
    withProject(io, async (ctx) => {
      const choices: Choice[] = [...new Set(refs.map((r) => r.toUpperCase()))].map((r) => ({ ref: r, id: refId(r, 'approval'), decision: 'reject', reason: opts.reason }));
      if (choices.length === 1) {
        const detail = getApproval(ctx, choices[0]!.id);
        const confirmation = await confirmHuman(io, approvalCard(detail, 1, 1, paint(io.color)), tx('reject {ref}', { ref: detail.approval.ref }));
        emit(io, opts.json, reject(ctx, choices[0]!.id, opts.reason, confirmation), formatApprovalResult);
        return;
      }
      const details = choices.flatMap((c, i) => approvalCard(getApproval(ctx, c.id), i + 1, choices.length, paint(io.color)));
      const confirmation = await confirmHuman(io, details, tx('reject {ref}', { ref: choices.map((c) => c.ref).join(', ') }));
      applyAll(io, ctx, choices, confirmation, opts.json);
    }),
  );

  withCommon(
    program
      .command('archive')
      .description('archive an active memory entry, decision or rule (interactive terminal required)')
      .argument('<ref>', 'e.g. R-2, D-1 or M-7')
      .requiredOption('--reason <text>', 'why it no longer applies'),
    { actor: false },
  ).action((refInput: string, opts: { json?: boolean; reason: string }) =>
    withProject(io, async (ctx) => {
      const ref = parseRef(refInput);
      const confirmation = await confirmHuman(io, [tx('Archive {ref}: {reason}', { ref: refInput.toUpperCase(), reason: opts.reason })], tx('archive {ref}', { ref: refInput.toUpperCase() }));
      emit(io, opts.json, archive(ctx, ref, opts.reason, confirmation), (r) => `${tx('{ref} archived.', { ref: r.ref })}\n`);
    }),
  );
}
