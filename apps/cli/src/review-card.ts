import type { ApprovalDetail } from '@projectbrain/core';
import type { EvidenceView } from '@projectbrain/shared';
import { DEFAULT_COLUMNS, inline, longNotice, markedRows, marksLegend, NAME_CELLS, sentence, type Entry } from './agent-text.js';
import type { Paint } from './color.js';
import { importLines } from './format-entities.js';
import { translateText, tx } from './i18n.js';

/**
 * One pending request as a short card for `projectbrain review`: what kind of thing it is, the
 * text to judge, who proposed it, and what approving it does. Statuses, versions and other
 * bookkeeping stay out; `review show` keeps the full record.
 */

/** An agent by its name; anyone else keeps the prefix, so that an agent called "user" is not mistaken for a person. */
const agent = (actor: string) => actor.replace(/^agent:/, '');

/** A date the person reads: "2026-12-18 17:05" in local time. */
function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A longer request does not fit a screen: the card stops here, and the rest is shown before it can be approved. */
const CARD_LINES = 200;

/** The text to judge, line by line: what the agent wrote, with ProjectBrain's labels before it. */
function entriesOf(d: ApprovalDetail, c: Paint): Entry[] {
  const t = d.target;
  const blank: Entry = { text: '' };
  const labelled = (...texts: string[]): Entry[] => texts.map((text) => ({ text }));
  let main: string;
  let details: Entry[] = [];

  if ('counts' in t) {
    main = t.title;
    details = labelled(...importLines(t).slice(1));
  } else if ('gate' in t) {
    main = `${t.task.ref}  ${t.task.title}`;
    // Each criterion with the evidence the agent gave for it, so the person can judge the work here.
    const evidence = new Map(t.evidence.filter((e) => e.current).map((e) => [e.ref, e]));
    const told = new Set<string>();
    const tell = (e: EvidenceView): Entry[] => {
      // In full the first time; evidence that covers several criteria is only named after that.
      const again = told.has(e.ref);
      told.add(e.ref);
      return [
        { text: `    ${e.ref} [${e.kind}]: ${e.summary}`, tone: c.dim },
        ...(!again && e.details ? [{ text: `      ${tx('Details: {text}', { text: e.details })}`, tone: c.dim }] : []),
      ];
    };
    details = [
      ...(t.task.description ? [...labelled(tx('Description: {text}', { text: t.task.description })), blank] : []),
      ...t.gate.criteria.flatMap((x): Entry[] => [
        { text: `${x.evidence.length ? '✓' : '✗'} ${x.text}`, mark: x.evidence.length ? c.green : c.red },
        ...x.evidence.flatMap((ref) => (evidence.has(ref) ? tell(evidence.get(ref)!) : [])),
      ]),
    ];
    // Evidence no criterion names, such as all of it on a task without criteria.
    const rest = [...evidence.values()].filter((e) => !told.has(e.ref));
    if (rest.length > 0) details.push({ text: tx('Evidence:') }, ...rest.flatMap(tell));
    if (!t.gate.passed) details.push({ text: tx('Gate: not yet finishable:') }, ...t.gate.unmet.map((u) => ({ text: `  - ${translateText(u)}`, tone: c.red })));
  } else if ('title' in t) {
    main = t.title;
    details = [
      ...labelled(
        tx('Decision: {text}', { text: t.decision }),
        ...(t.context ? [tx('Context: {text}', { text: t.context })] : []),
        ...(t.consequences ? [tx('Consequences: {text}', { text: t.consequences })] : []),
      ),
      ...(d.replaces ? [{ text: tx('Replaces {ref}: {title}', { ref: d.replaces.ref, title: `${d.replaces.title}: ${d.replaces.decision}` }), tone: c.dim }] : []),
    ];
  } else if ('severity' in t) {
    main = t.text;
    if (t.scope) details = labelled(tx('only in {scope}', { scope: t.scope }));
  } else {
    main = t.summary;
    details = [
      ...labelled(...(t.key ? [tx('Key: {key}', { key: t.key })] : []), ...(t.value !== null ? [tx('Value: {value}', { value: JSON.stringify(t.value) })] : [])),
      ...t.sources.map((s) => ({ text: tx('Source: {path}', { path: s.path }), tone: c.dim })),
      ...(d.replacesMemory ? [{ text: tx('Replaces {ref}: {title}', { ref: d.replacesMemory.ref, title: d.replacesMemory.summary }), tone: c.dim }] : []),
    ];
  }
  return [{ text: main, tone: c.bold }, ...(details.length ? [blank, ...details] : [])];
}

const bodyRows = (d: ApprovalDetail, c: Paint, columns: number): string[] => markedRows(entriesOf(d, c), columns, c.dim);

/** What the card leaves out. A person has to see these lines too before approving. */
export function hiddenLines(d: ApprovalDetail, c: Paint, columns = DEFAULT_COLUMNS): string[] {
  return bodyRows(d, c, columns).slice(CARD_LINES);
}

/**
 * The card: ProjectBrain's own lines start at the edge, everything that holds agent text is
 * marked (agent-text.ts), whatever kind of request it is.
 */
export function approvalCard(d: ApprovalDetail, index: number, total: number, c: Paint, columns = DEFAULT_COLUMNS, height?: number): string[] {
  const t = d.target;
  const a = d.approval;
  const counter = total > 1 ? ` ${a.ref}  ${index}/${total} ` : ` ${a.ref} `;
  const rule = c.dim(`──${counter}${'─'.repeat(Math.max(4, Math.min(64, columns) - counter.length - 2))}`);

  let kind: string;
  let effect: string;
  let by: string;
  let at: string;
  if ('counts' in t) {
    kind = tx('Import package');
    effect = tx('Approve: all of it is written at once (phases, tasks, decisions, questions). Reject: nothing is written.');
    by = t.proposedBy;
    at = t.createdAt;
  } else if ('gate' in t) {
    kind = tx('Task review');
    effect = tx('Approve: {ref} is done. Reject: it goes back to the agent.', { ref: t.task.ref });
    by = a.requestedBy;
    at = a.createdAt;
  } else if ('title' in t) {
    kind = a.action === 'supersede' && d.replaces ? tx('Decision, replaces {ref}', { ref: d.replaces.ref }) : tx('Decision');
    effect = tx('Approve: every agent follows this decision.');
    by = t.proposedBy;
    at = t.createdAt;
  } else if ('severity' in t) {
    kind = t.severity === 'mandatory' ? tx('Rule, mandatory') : tx('Rule, advisory');
    effect = t.severity === 'mandatory' ? tx('Approve: every agent must follow this rule.') : tx('Approve: agents see this rule as advice.');
    by = t.proposedBy;
    at = t.createdAt;
  } else {
    kind = `${tx('Memory')}  ·  ${t.kind}`;
    effect = tx('Approve: agents treat this as true.');
    by = a.requestedBy;
    at = t.updatedAt;
  }

  const rows = bodyRows(d, c, columns);
  const left = rows.length - CARD_LINES;
  const notices = [
    ...(left > 0
      ? [
          'counts' in t
            ? tx('{n} more lines are not shown here. Read all of it before you approve: projectbrain imports show {ref}', { n: left, ref: t.ref })
            : tx('{n} more lines are not shown here. They are shown before you can approve.', { n: left }),
        ]
      : []),
    ...longNotice(Math.min(rows.length, CARD_LINES), height),
  ];
  return [
    ...(index === 1 ? [c.dim(marksLegend())] : []),
    rule,
    c.bold(c.cyan(kind)),
    '',
    ...rows.slice(0, CARD_LINES),
    '',
    ...(notices.length ? [...notices.map((n) => c.red(n)), ''] : []),
    c.dim(sentence(tx('Proposed by {by}, {at}', { by: inline(agent(by), NAME_CELLS), at: shortDate(at) }), columns)),
    c.yellow(effect),
    '',
  ];
}

/** The answer line: the keys in colour, then the question mark the person answers after. */
export function choicePrompt(c: Paint): string {
  return `${c.green(`[a] ${tx('approve')}`)}   ${c.red(`[r] ${tx('reject')}`)}   ${c.dim(`[s] ${tx('skip')}   [q] ${tx('stop')}`)}  › `;
}
