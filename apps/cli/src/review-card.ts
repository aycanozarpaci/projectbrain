import type { ApprovalDetail } from '@projectbrain/core';
import type { Paint } from './color.js';
import { importLines } from './format-entities.js';
import { tx } from './i18n.js';
import { shown as S } from './safe-text.js';

/**
 * One pending request as a short card for `projectbrain review`: what kind of thing it is, the
 * text to judge, who proposed it, and what approving it does. Statuses, versions and other
 * bookkeeping stay out; `review show` keeps the full record.
 */

const agent = (actor: string) => actor.replace(/^(agent|cli|ui):/, '');

/** A date the person reads: "2026-12-18 17:05" in local time. */
function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function approvalCard(d: ApprovalDetail, index: number, total: number, c: Paint, width = 64): string[] {
  const t = d.target;
  const a = d.approval;
  const counter = total > 1 ? ` ${a.ref}  ${index}/${total} ` : ` ${a.ref} `;
  const rule = c.dim(`──${counter}${'─'.repeat(Math.max(4, width - counter.length - 2))}`);

  let kind: string;
  let extra: string[] = [];
  let main: string;
  let details: string[] = [];
  let effect: string;
  let by: string;
  let at: string;

  if ('counts' in t) {
    kind = tx('Import package');
    main = S(t.title);
    details = [...importLines(t, 40).slice(1).map(S), '', c.dim(tx('Everything in it: projectbrain imports show {ref}', { ref: t.ref }))];
    effect = tx('Approve: all of it is written at once (phases, tasks, decisions, questions). Reject: nothing is written.');
    by = t.proposedBy;
    at = t.createdAt;
  } else if ('gate' in t) {
    kind = tx('Task review');
    main = `${t.task.ref}  ${S(t.task.title)}`;
    // Each criterion with the evidence the agent gave for it, so the person can judge the work here.
    const evidence = new Map(t.evidence.filter((e) => e.current).map((e) => [e.ref, S(e.summary)]));
    details = t.gate.criteria.flatMap((x) => [
      `${x.evidence.length ? c.green('✓') : c.red('✗')} ${S(x.text)}`,
      ...x.evidence.map((ref) => c.dim(`    ${ref}: ${evidence.get(ref) ?? ''}`)),
    ]);
    effect = tx('Approve: {ref} is done. Reject: it goes back to the agent.', { ref: t.task.ref });
    by = t.task.createdBy;
    at = a.createdAt;
  } else if ('title' in t) {
    kind = a.action === 'supersede' && d.replaces ? tx('Decision, replaces {ref}', { ref: d.replaces.ref }) : tx('Decision');
    main = S(t.title);
    details = [
      tx('Decision: {text}', { text: S(t.decision) }),
      ...(t.context ? [tx('Context: {text}', { text: S(t.context) })] : []),
      ...(t.consequences ? [tx('Consequences: {text}', { text: S(t.consequences) })] : []),
      ...(d.replaces ? [c.dim(tx('Replaces {ref}: {title}', { ref: d.replaces.ref, title: S(d.replaces.title) }))] : []),
    ];
    effect = tx('Approve: every agent follows this decision.');
    by = t.proposedBy;
    at = t.createdAt;
  } else if ('severity' in t) {
    kind = t.severity === 'mandatory' ? tx('Rule, mandatory') : tx('Rule, advisory');
    if (t.scope) extra = [tx('only in {scope}', { scope: S(t.scope) })];
    main = S(t.text);
    effect = t.severity === 'mandatory' ? tx('Approve: every agent must follow this rule.') : tx('Approve: agents see this rule as advice.');
    by = t.proposedBy;
    at = t.createdAt;
  } else {
    kind = tx('Memory');
    main = S(t.summary);
    details = t.sources.map((s) => c.dim(tx('Source: {path}', { path: S(s.path) })));
    effect = tx('Approve: agents treat this as true.');
    by = a.requestedBy;
    at = t.updatedAt;
  }

  return [
    rule,
    `${c.bold(c.cyan(kind))}${extra.length ? c.dim(`  ·  ${extra.join('  ·  ')}`) : ''}`,
    '',
    c.bold(main),
    ...(details.length ? ['', ...details] : []),
    '',
    c.dim(tx('Proposed by {by}, {at}', { by: S(agent(by)), at: shortDate(at) })),
    c.yellow(effect),
    '',
  ];
}

/** The answer line: the keys in colour, then the question mark the person answers after. */
export function choicePrompt(c: Paint): string {
  return `${c.green(`[a] ${tx('approve')}`)}   ${c.red(`[r] ${tx('reject')}`)}   ${c.dim(`[s] ${tx('skip')}   [q] ${tx('stop')}`)}  › `;
}
