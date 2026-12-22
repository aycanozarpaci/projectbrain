import type { Command } from 'commander';
import { approvalDigest, getApproval, listApprovals, requestMissingReviews, type ProjectContext } from '@projectbrain/core';
import { approve, archive, reject } from '@projectbrain/core/trusted';
import { APPROVAL_STATUSES, formatRef, isPbError, parseRef, PbError, type ApprovalView } from '@projectbrain/shared';
import { DEFAULT_ROWS, longNotice, sentence } from '../agent-text.js';
import { emit, windowWidth } from '../common.js';
import { paint, type Paint } from '../color.js';
import { formatApprovalDetail, formatApprovalResult, formatApprovals } from '../format-entities.js';
import { translateText, tx } from '../i18n.js';
import type { Io } from '../io.js';
import { approvalCard, choicePrompt, hiddenLines } from '../review-card.js';
import { confirmHuman, DEFAULT_ACTOR, refId, withCommon, withProject } from './shared-options.js';

/**
 * Files review requests for tasks that wait in review with nobody asked (moved there before every
 * review filed one), and says so on stderr so JSON output stays clean.
 */
function askMissingReviews(io: Io, ctx: ProjectContext): void {
  const filed = requestMissingReviews(ctx, DEFAULT_ACTOR);
  if (filed.length > 0) io.err(`${tx('Asked you to review {list}: they were waiting in review with nobody asked.', { list: filed.join(', ') })}\n`);
}

/** An approval stands for exactly what was shown: `digest` identifies it (see core approvalDigest). */
type Choice = { ref: string; id: number; decision: 'approve'; digest: string } | { ref: string; id: number; decision: 'reject'; reason: string };

/** One line per decision, shown before the single confirmation code. */
function choiceLines(choices: Choice[], c: Paint = paint(false)): string[] {
  const verb = { approve: tx('approve'), reject: tx('reject') };
  const width = Math.max(verb.approve.length, verb.reject.length);
  const tone = { approve: c.green, reject: c.red };
  return choices.map((x) => `  ${tone[x.decision](verb[x.decision].padEnd(width))} ${x.ref}${x.decision === 'reject' ? `: ${x.reason}` : ''}`);
}

interface Outcome {
  results: ApprovalView[];
  /** Why a request was not changed, by ref. */
  failures: Map<string, string>;
  firstError: unknown;
}
const noOutcome = (): Outcome => ({ results: [], failures: new Map(), firstError: undefined });

const isStale = (err: unknown) => isPbError(err) && err.code === 'APPROVAL_STALE';

function fail(o: Outcome, ref: string, err: unknown): void {
  o.firstError ??= err;
  o.failures.set(ref, tx('{ref} was not changed: {reason}', { ref, reason: translateText(err instanceof Error ? err.message : String(err)) }));
}

/**
 * Applies every decision with the one confirmation the person gave for all of them. Returns the
 * refs whose content changed after it was shown: those are still pending and must be shown again.
 */
function applyAll(ctx: ProjectContext, choices: Choice[], confirmation: Parameters<typeof approve>[2], o: Outcome): string[] {
  const stale: string[] = [];
  for (const c of choices) {
    try {
      o.results.push(c.decision === 'approve' ? approve(ctx, c.id, confirmation, c.digest) : reject(ctx, c.id, c.reason, confirmation));
    } catch (err) {
      if (isStale(err)) stale.push(c.ref);
      else fail(o, c.ref, err);
    }
  }
  return stale;
}

function report(io: Io, { results, failures, firstError }: Outcome, json?: boolean): void {
  // Nothing changed at all: fail like the single-request commands do, with the same error.
  if (results.length === 0 && firstError !== undefined) throw firstError;
  if (json) io.out(`${JSON.stringify({ resolved: results, failed: [...failures.values()] }, null, 2)}\n`);
  else {
    for (const r of results) io.out(formatApprovalResult(r));
    // A reason can repeat what an agent wrote, such as the question that blocks a task.
    for (const f of failures.values()) io.err(`${sentence(f, windowWidth(io))}\n`);
  }
}

function sayStale(io: Io, refs: string[]): void {
  io.err(`\n${paint(io.color).yellow(tx('{refs} changed since it was shown. Nothing was approved for it; this is what it says now.', { refs: refs.join(', ') }))}\n`);
}

/** Prints what a card left out, so that nothing is approved unseen, and how much there was to read. */
function showRest(io: Io, ref: string, hidden: string[]): void {
  const c = paint(io.color);
  io.err(`\n${c.bold(tx('The rest of {ref}:', { ref }))}\n${hidden.join('\n')}\n\n${longNotice(hidden.length, io.rows).map((n) => `${c.red(n)}\n\n`).join('')}`);
}

/** Several cards at once: each may fit the window while all of them do not. */
const batchNotice = (io: Io, cards: string[], count: number): string[] =>
  count > 1 && cards.length > (io.rows ?? DEFAULT_ROWS) ? longNotice(cards.length, io.rows).map((n) => paint(io.color).red(n)) : [];

/**
 * `review approve`: shows the requests, asks for one code and approves exactly what was shown. A
 * request that changed in between is shown again and needs a new code; the others are approved.
 */
async function approveShown(io: Io, ctx: ProjectContext, refs: string[], o: Outcome): Promise<void> {
  const c = paint(io.color);
  for (let queue = refs; queue.length > 0; ) {
    const shown = queue.map((ref) => ({ ref, id: refId(ref, 'approval'), detail: getApproval(ctx, refId(ref, 'approval')) }));
    const cards = shown.flatMap((x, i) => approvalCard(x.detail, i + 1, shown.length, c, io.columns, io.rows));
    const hidden = shown.map((x) => ({ ref: x.ref, lines: hiddenLines(x.detail, c, io.columns) })).filter((x) => x.lines.length > 0);
    let details = [...cards, ...batchNotice(io, cards, shown.length)];
    if (hidden.length > 0 && io.prompter.isInteractive()) {
      io.err(`${cards.join('\n')}\n\n`);
      const answer = await io.prompter.ask(`${tx('Not everything is shown yet. Type "all" to see the rest:')} `);
      if (!/^["']?all["']?$/i.test(answer.trim())) throw new PbError('CONFIRMATION_MISMATCH', tx('the whole request has to be shown before it can be approved; nothing was changed'));
      for (const x of hidden) showRest(io, x.ref, x.lines);
      details = [];
    }
    const confirmation = await confirmHuman(io, details, tx('approve {ref}', { ref: queue.join(', ') }));
    const stale = applyAll(ctx, shown.map(({ ref, id, detail }) => ({ ref, id, decision: 'approve', digest: approvalDigest(detail) })), confirmation, o);
    if (stale.length > 0) sayStale(io, stale);
    queue = stale;
  }
}

/**
 * `projectbrain review` in an interactive terminal: every pending request in turn, a = approve,
 * r = reject (asks for a reason), s = skip, q = stop; then one confirmation code for all choices.
 * Requests that changed before the code was typed are gone through again.
 */
async function walkThrough(io: Io, ctx: ProjectContext, pending: ApprovalView[]): Promise<void> {
  const o = noOutcome();
  let queue = pending;
  try {
    while (queue.length > 0) {
      const stale = await walkOnce(io, ctx, queue, o);
      if (stale.length > 0) sayStale(io, stale);
      queue = queue.filter((a) => stale.includes(a.ref));
    }
  } catch (err) {
    // A wrong code in a later round must not hide what the earlier round already wrote.
    if (o.results.length > 0) report(io, o);
    throw err;
  }
  if (o.results.length === 0 && o.firstError === undefined) io.out(`${tx('Nothing was changed.')}\n`);
  else report(io, o);
}

/** One round of the walk; returns the refs that changed after they were shown. */
async function walkOnce(io: Io, ctx: ProjectContext, pending: ApprovalView[], o: Outcome): Promise<string[]> {
  const c = paint(io.color);
  io.err(`${c.bold(pending.length === 1 ? tx('1 request waits for you.') : tx('{n} requests wait for you.', { n: pending.length }))}\n`);
  const choices: Choice[] = [];
  for (const [index, a] of pending.entries()) {
    const id = parseRef(a.ref, 'approval').id;
    const detail = getApproval(ctx, id);
    io.err(`\n${approvalCard(detail, index + 1, pending.length, c, io.columns, io.rows).join('\n')}\n`);
    let hidden = hiddenLines(detail, c, io.columns);
    let answer = '';
    while (!['a', 'r', 's', 'q'].includes(answer)) {
      answer = (await io.prompter.ask(choicePrompt(c))).trim().toLowerCase().slice(0, 1);
      if (answer === 'a' && hidden.length > 0) {
        showRest(io, a.ref, hidden);
        io.err(`${tx('Now all of {ref} is shown. Choose again.', { ref: a.ref })}\n`);
        hidden = [];
        answer = '';
      }
    }
    if (answer === 'q') break;
    if (answer === 'a') choices.push({ ref: a.ref, id, decision: 'approve', digest: approvalDigest(detail) });
    if (answer === 'r') {
      const reason = (await io.prompter.ask(`${tx('Why is {ref} rejected?', { ref: a.ref })} `)).trim();
      if (reason === '') io.err(`${tx('No reason given; {ref} is skipped.', { ref: a.ref })}\n`);
      else choices.push({ ref: a.ref, id, decision: 'reject', reason });
    }
  }
  if (choices.length === 0) return [];
  const what = choices.length === 1 ? tx('apply this decision') : tx('apply these {n} decisions', { n: choices.length });
  const confirmation = await confirmHuman(io, ['', c.bold(tx('You chose:')), ...choiceLines(choices, c)], what);
  return applyAll(ctx, choices, confirmation, o);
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
          emit(io, opts.json, listApprovals(ctx, opts.all ? APPROVAL_STATUSES : ['pending']), (l) => formatApprovals(l, windowWidth(io)));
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
        emit(io, opts.json, listApprovals(ctx, opts.all ? APPROVAL_STATUSES : ['pending']), (l) => formatApprovals(l, windowWidth(io)));
      }),
    );

  withCommon(review.command('show').description('show a request and the proposal behind it').argument('<approval>', 'e.g. A-1'), {
    actor: false,
  }).action((ref: string, opts: { json?: boolean }) =>
    withProject(io, (ctx) => emit(io, opts.json, getApproval(ctx, refId(ref, 'approval')), (d) => formatApprovalDetail(d, windowWidth(io)))),
  );

  withCommon(
    review
      .command('approve')
      .description('approve one or more proposals with one confirmation code (interactive terminal required)')
      .argument('<approvals...>', 'e.g. A-1, or A-1 A-2 A-3'),
    { actor: false },
  ).action((refs: string[], opts: { json?: boolean }) =>
    withProject(io, async (ctx) => {
      const list = [...new Set(refs.map((r) => formatRef('approval', refId(r, 'approval'))))];
      const o = noOutcome();
      try {
        await approveShown(io, ctx, list, o);
      } catch (err) {
        // Nothing written yet: a plain refusal. Otherwise say what was written and what was not.
        if (o.results.length === 0) throw err;
        const settled = new Set(o.results.map((r) => r.ref));
        for (const ref of list) if (!settled.has(ref) && !o.failures.has(ref)) fail(o, ref, err);
      }
      if (list.length === 1 && o.results.length === 1) emit(io, opts.json, o.results[0]!, formatApprovalResult);
      else report(io, o, opts.json);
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
        const confirmation = await confirmHuman(io, approvalCard(detail, 1, 1, paint(io.color), io.columns, io.rows), tx('reject {ref}', { ref: detail.approval.ref }));
        emit(io, opts.json, reject(ctx, choices[0]!.id, opts.reason, confirmation), formatApprovalResult);
        return;
      }
      const details = choices.flatMap((c, i) => approvalCard(getApproval(ctx, c.id), i + 1, choices.length, paint(io.color), io.columns, io.rows));
      const confirmation = await confirmHuman(io, [...details, ...batchNotice(io, details, choices.length)], tx('reject {ref}', { ref: choices.map((c) => c.ref).join(', ') }));
      const o = noOutcome();
      applyAll(ctx, choices, confirmation, o);
      report(io, o, opts.json);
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
