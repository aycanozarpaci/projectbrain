import { inline, markedRows, marksLegend, sentence, type Entry } from './agent-text.js';
import { paint } from './color.js';
import type {
  ApprovalView,
  DecisionView,
  DoctorResult,
  EvidenceView,
  ImportProposalResult,
  ImportView,
  MemoryView,
  NextResult,
  PhaseView,
  ProposalResult,
  QuestionView,
  RuleView,
  TaskDetail,
  TaskView,
} from '@projectbrain/shared';
import type { ApprovalDetail } from '@projectbrain/core';
import { statusWord } from './format.js';
import { translateText, tx } from './i18n.js';

// Status values in brackets ("[ready]", "[active]") stay as they are typed on the command line.

const lines = (xs: string[]) => `${xs.join('\n')}\n`;
const empty = (message: string) => `${message}\n`;

export function formatProposal(r: ProposalResult): string {
  return lines([
    tx('Proposed {target}. It is not active until a person approves it.', { target: r.target }),
    tx('Approval request: {ref}  ({summary})', { ref: r.approval.ref, summary: r.approval.summary }),
    tx('A person decides it with "projectbrain review" in a terminal, or in the dashboard that "projectbrain ui" opens.'),
  ]);
}

const STATE_MARK: Record<string, string> = { planned: '·', in_progress: '▶', waiting: '⏳', on_hold: '⏸', to_verify: '?', done: '✓' };

function countLine(c: ImportView['counts']): string {
  return tx('{phases} phases, {tasks} tasks, {decisions} decisions, {questions} questions', c);
}

export function formatImportProposal(r: ImportProposalResult): string {
  const known = r.existing.phases + r.existing.tasks + r.existing.decisions + r.existing.questions;
  return lines([
    tx('Proposed {target}: {counts}. Nothing is written until a person approves it.', { target: r.target, counts: countLine(r.counts) }),
    ...(known > 0 ? [tx('Already imported earlier (these are updated, not added): {counts}', { counts: countLine(r.existing) })] : []),
    tx('Approval request: {ref}  ({summary})', { ref: r.approval.ref, summary: r.approval.summary }),
    tx('A person decides it with "projectbrain review" in a terminal, or in the dashboard that "projectbrain ui" opens.'),
  ]);
}

export function formatImports(list: ImportView[], columns = Infinity): string {
  if (list.length === 0) return empty(tx('No import packages.'));
  return lines(list.map((i) => sentence(`${i.ref.padEnd(6)} [${i.status}] ${inline(i.title)}  (${countLine(i.counts)})`, columns)));
}

/**
 * Everything a package writes, and what it replaces: a person approves all of it at once. Each
 * item is one entry (see agent-text.ts): line breaks inside it come from the agent. Whether an
 * item is new stands before its title, so a title cannot make it look like one that is there already.
 */
export function importLines(i: ImportView): string[] {
  const known = i.existing.phases + i.existing.tasks + i.existing.decisions + i.existing.questions;
  const stays = tx('(stays as it is)');
  /** Once applied, nothing is new or updated any more. */
  const is = (existing: boolean, word: string) => (existing ? `${word} ` : i.status === 'proposed' ? `${tx('(new)')} ` : '');
  const phase = (p: ImportView['phases'][number]): string[] => {
    const was = p.previous;
    return [
      `${STATE_MARK[p.state] ?? ' '} ${p.key.padEnd(6)} ${is(p.existing, tx('(update)'))}${p.name}${p.tasks ? `  (${p.done}/${p.tasks})` : ''}${p.stateNote ? `  — ${p.stateNote}` : ''}`,
      ...(was && was.name !== p.name ? [`    ${tx('Name now: {text}', { text: was.name })}`] : []),
      ...(was?.state && was.state !== p.state ? [`    ${tx('State: {from} -> {to}', { from: was.state, to: p.state })}`] : []),
      ...(was?.stateNote && was.stateNote !== p.stateNote
        ? [`    ${p.stateNote ? tx('Note now: {text}', { text: was.stateNote }) : tx('Note removed: {text}', { text: was.stateNote })}`]
        : []),
      ...(p.description ? [`    ${tx('Description: {text}', { text: p.description })}`] : []),
      ...(was?.description && was.description !== p.description
        ? [`    ${p.description ? tx('Description now: {text}', { text: was.description }) : tx('Description removed: {text}', { text: was.description })}`]
        : []),
      ...(p.source ? [`    ${tx('Source: {path}', { path: p.source })}`] : []),
      ...p.items.flatMap((t) => [
        `    [${t.from !== null && t.from !== t.to ? `${t.from} -> ` : ''}${t.to}] ${is(t.task !== null, t.task ?? '')}${t.title}${t.from !== null && t.from === t.to ? `  ${stays}` : ''}${t.now ? `  ${tx('(now {status})', { status: t.now })}` : ''}`,
        ...(t.unmet.length > 0 ? [`      ${tx('Reported done, but it cannot be finished yet: {unmet}', { unmet: t.unmet.map(translateText).join('; ') })}`] : []),
        ...(t.criteria.length > 0
          ? [`      ${tx('Then counts as met (✗: no evidence but this package):')}`, ...t.criteria.flatMap((x) => [`      ${x.met ? '✓' : '✗'} ${x.text}`, ...x.evidence.map((e) => `        ${e}`)])]
          : []),
        ...(t.description ? [`      ${tx('Description: {text}', { text: t.description })}`] : []),
      ]),
    ];
  };
  return [
    `${i.ref} [${i.status}] ${i.title}`,
    countLine(i.counts),
    ...(known > 0 ? [tx('Already imported earlier (these are updated, not added): {counts}', { counts: countLine(i.existing) })] : []),
    tx('Read from {n} files', { n: i.sources.length }),
    '',
    ...i.phases.flatMap(phase),
    ...(i.decisions.length > 0 ? ['', tx('Decisions:')] : []),
    ...i.decisions.flatMap((d) => [
      `- ${d.key}  ${is(d.existing, stays)}${d.title}`,
      `    ${tx('Decision: {text}', { text: d.decision })}`,
      ...(d.context ? [`    ${tx('Context: {text}', { text: d.context })}`] : []),
      ...(d.phase ? [`    ${tx('Phase: {key}', { key: d.phase })}`] : []),
      ...(d.source ? [`    ${tx('Source: {path}', { path: d.source })}`] : []),
    ]),
    ...(i.questions.length > 0 ? ['', tx('Questions:')] : []),
    ...i.questions.flatMap((q) => [
      `- ${q.key}  ${is(q.existing, tx('(update)'))}${q.blocking ? `${tx('BLOCKING')}  ` : ''}${q.text}`,
      ...(q.answer ? [`    ${tx('Answer: {text}', { text: q.answer })}`] : []),
      ...(q.phase ? [`    ${tx('Phase: {key}', { key: q.phase })}`] : []),
      ...(q.source ? [`    ${tx('Source: {path}', { path: q.source })}`] : []),
    ]),
  ];
}

/** A full view for a person who decides, or prepares to: agent text is marked as on the cards. */
const marked = (texts: string[], columns: number): string[] => markedRows(texts.map((text): Entry => ({ text })), columns, paint(false).dim);

export function formatImport(i: ImportView, columns = Infinity): string {
  return lines([marksLegend(), ...marked(importLines(i), columns)]);
}

export function formatDecisions(ds: DecisionView[]): string {
  if (ds.length === 0) return empty(tx('No decisions.'));
  return lines(ds.map((d) => `${d.ref.padEnd(6)} [${d.status}] ${d.title}${d.supersedes ? `  (${tx('supersedes {ref}', { ref: d.supersedes })})` : ''}`));
}

const proposedBy = (by: string, at: string, version: number) => tx('Proposed by {by} at {at}; version {version}', { by, at, version });

/** One entry per text, so that line breaks in an entry are the agent's; the same for the functions below. */
const decisionLines = (d: DecisionView): string[] => [
  `${d.ref} [${d.status}, ${d.verification}] ${d.title}`,
  tx('Decision: {text}', { text: d.decision }),
  ...(d.context ? [tx('Context: {text}', { text: d.context })] : []),
  ...(d.consequences ? [tx('Consequences: {text}', { text: d.consequences })] : []),
  ...(d.supersedes ? [tx('Supersedes: {ref}', { ref: d.supersedes })] : []),
  ...(d.supersededBy ? [tx('Superseded by: {ref}', { ref: d.supersededBy })] : []),
  proposedBy(d.proposedBy, d.createdAt, d.version),
];
export const formatDecision = (d: DecisionView): string => lines(decisionLines(d));

export function formatRules(rs: RuleView[]): string {
  if (rs.length === 0) return empty(tx('No rules.'));
  return lines(rs.map((r) => `${r.ref.padEnd(6)} [${r.status}] ${r.severity.toUpperCase()}${r.scope ? ` (${r.scope})` : ''}: ${r.text}`));
}

const ruleLines = (r: RuleView): string[] => [
  `${r.ref} [${r.status}, ${r.verification}] ${r.severity}${r.scope ? `, ${tx('scope: {scope}', { scope: r.scope })}` : ''}`,
  r.text,
  proposedBy(r.proposedBy, r.createdAt, r.version),
];
export const formatRule = (r: RuleView): string => lines(ruleLines(r));

export function formatMemoryList(ms: MemoryView[]): string {
  if (ms.length === 0) return empty(tx('No memory entries.'));
  return lines(ms.map((m) => `${m.ref.padEnd(6)} [${m.status}] ${m.kind}: ${m.summary}`));
}

const memoryLines = (m: MemoryView): string[] => [
  `${m.ref} [${m.status}, ${m.verification}] ${m.kind}${m.key ? ` ${m.key}` : ''}`,
  m.summary,
  ...(m.value !== null ? [tx('Value: {value}', { value: JSON.stringify(m.value) })] : []),
  tx('Provenance: {provenance}', { provenance: m.provenance }),
  ...m.sources.map((s) =>
    s.sha256AtCapture
      ? tx('Source: {path} (sha256 {hash}…)', { path: s.path, hash: s.sha256AtCapture.slice(0, 12) })
      : tx('Source: {path} (presence)', { path: s.path }),
  ),
  ...(m.supersededBy ? [tx('Superseded by: {ref}', { ref: m.supersededBy })] : []),
  tx('Version {version}, updated {at}', { version: m.version, at: m.updatedAt }),
];
export const formatMemory = (m: MemoryView): string => lines(memoryLines(m));

export function formatTasks(ts: TaskView[]): string {
  if (ts.length === 0) return empty(tx('No tasks.'));
  return lines(ts.map(taskLine));
}

function taskLine(t: TaskView): string {
  const extra = [t.phase, t.requiresReview ? tx('review') : '', t.dependsOn.length ? tx('after {refs}', { refs: t.dependsOn.join(', ') }) : '']
    .filter(Boolean)
    .join(', ');
  return `${t.ref.padEnd(6)} [${t.status}] ${t.title}  (v${t.version}${extra ? `; ${extra}` : ''})`;
}

const refStatus = (x: { ref: string; status: string }) => `${x.ref} (${x.status})`;

function taskDetailLines(d: TaskDetail): string[] {
  const t = d.task;
  return [
    `${t.ref} [${t.status}] ${t.title}  (${tx('version {version}', { version: t.version })})`,
    ...(t.description ? [t.description] : []),
    ...(d.phase ? [tx('Phase: {ref} {name}', { ref: d.phase.ref, name: d.phase.name })] : []),
    ...(t.requiresReview
      ? [d.pendingReview ? tx("Requires a person's review before done (waiting: {ref}).", { ref: d.pendingReview }) : tx("Requires a person's review before done.")]
      : []),
    ...(d.gate.criteria.length > 0
      ? [
          tx('Acceptance criteria (evidence round {round}):', { round: t.evidenceRound }),
          ...d.gate.criteria.map((c) => `  ${c.index}. ${c.text}  [${c.evidence.length ? c.evidence.join(', ') : tx('no evidence')}]`),
        ]
      : [tx('No acceptance criteria yet.')]),
    ...(d.dependsOn.length ? [tx('Depends on: {list}', { list: d.dependsOn.map(refStatus).join(', ') })] : []),
    ...(d.dependents.length ? [tx('Needed by: {list}', { list: d.dependents.map(refStatus).join(', ') })] : []),
    ...(d.evidence.length ? [tx('Evidence:'), ...d.evidence.flatMap(evidenceLines)] : []),
    ...(t.status === 'done' ? [] : d.gate.passed ? [tx('Gate: ready to finish.')] : [tx('Gate: not yet finishable:'), ...d.gate.unmet.map((u) => `  - ${translateText(u)}`)]),
    tx('Created by {by} at {at}', { by: t.createdBy, at: t.createdAt }),
  ];
}

export function formatTaskDetail(d: TaskDetail): string {
  // Further lines of evidence details are indented like the first.
  return lines(taskDetailLines(d).map((l) => (l.startsWith(DETAILS) ? l.replaceAll('\n', `\n${DETAILS}`) : l)));
}

const DETAILS = '      ';
function evidenceLines(e: EvidenceView): string[] {
  const criteria = e.criteria ? ` (${tx('criteria {list}', { list: e.criteria.join(', ') })})` : '';
  const earlier = e.current ? '' : ` [${tx('earlier round')}]`;
  return [`  ${e.ref} ${e.kind}${criteria}${earlier} ${tx('by {by}', { by: e.createdBy })}: ${e.summary}`, ...(e.details ? [`${DETAILS}${e.details}`] : [])];
}

export function formatEvidence(e: EvidenceView): string {
  return lines([tx('Recorded {ref} for {task} (round {round}).', { ref: e.ref, task: e.task, round: e.round }), ...evidenceLines(e)]);
}

export function formatPhases(ps: PhaseView[]): string {
  if (ps.length === 0) return empty(tx('No phases.'));
  return lines(
    ps.map((p) => {
      const total = Object.values(p.tasks).reduce((a, b) => a + b, 0);
      const done = tx('{done}/{total} done', { done: p.tasks.done, total });
      const head = `${String(p.position).padStart(2)}. ${p.ref.padEnd(5)} ${p.name}  [${p.status}; ${done}${p.requiresReview ? `; ${tx('review required')}` : ''}]`;
      return p.stateNote ? `${head}\n        ${p.stateNote}` : head;
    }),
  );
}

export function formatPhase(p: PhaseView): string {
  const counts = Object.entries(p.tasks)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${statusWord(s as TaskView['status'])}`)
    .join(', ');
  return lines([
    `${p.ref} ${p.name}  (${tx('position {position}, {status}, version {version}', { position: p.position, status: p.status, version: p.version })})`,
    ...(p.stateNote ? [tx('Waiting for: {note}', { note: p.stateNote })] : []),
    ...(p.source ? [tx('Source: {path}', { path: p.source }) + (p.sourceChanged ? ` (${tx('changed since the import')})` : '')] : []),
    ...(p.description ? [p.description] : []),
    ...(p.requiresReview ? [tx("Tasks in this phase require a person's review before done.")] : []),
    tx('Tasks: {counts}', { counts: counts || tx('none') }),
  ]);
}

export function formatNext(n: NextResult): string {
  const out: string[] = [];
  const group = (title: string, ts: TaskView[]) => {
    if (ts.length > 0) out.push(`${title}:`, ...ts.map((t) => `  ${taskLine(t)}`), '');
  };
  group(tx('In progress'), n.inProgress);
  group(tx('In review'), n.inReview);
  group(tx('Ready'), n.ready);
  if (n.waiting.length > 0) {
    out.push(`${tx('Waiting for dependencies')}:`, ...n.waiting.map((w) => `  ${taskLine(w.task)}  ${tx('waits for {refs}', { refs: w.waitingFor.join(', ') })}`), '');
  }
  group(tx('Blocked'), n.blocked);
  return out.length === 0 ? `${tx('Nothing to do: no tasks are ready, in progress, in review or blocked.')}\n` : lines(out.slice(0, -1));
}

export function formatDoctor(r: DoctorResult): string {
  const mark = { ok: 'ok   ', warn: 'WARN ', error: 'ERROR' } as const;
  const summary = r.ok
    ? r.warnings
      ? tx('No errors, {warnings} warning(s).', { warnings: r.warnings })
      : tx('No errors.')
    : tx('{errors} error(s), {warnings} warning(s).', { errors: r.errors, warnings: r.warnings });
  return lines([...r.checks.flatMap((c) => [`${mark[c.level]} ${translateText(c.name)}: ${translateText(c.message)}`, ...c.items.map((i) => `        ${translateText(i)}`)]), '', summary]);
}

export function formatTask(t: TaskView): string {
  return lines([
    `${t.ref} [${t.status}] ${t.title}  (${tx('version {version}', { version: t.version })})`,
    ...(t.description ? [t.description] : []),
    ...(t.acceptanceCriteria.length > 0 ? [tx('Acceptance criteria:'), ...t.acceptanceCriteria.map((c) => `  - ${c}`)] : [tx('No acceptance criteria yet.')]),
    tx('Created by {by} at {at}', { by: t.createdBy, at: t.createdAt }),
  ]);
}

export function formatQuestions(qs: QuestionView[]): string {
  if (qs.length === 0) return empty(tx('No open questions.'));
  return lines(qs.map((q) => `${q.ref.padEnd(6)} [${q.status}]${q.blocking ? ` ${tx('BLOCKING')}` : ''}${q.task ? ` (${q.task})` : ''} ${q.text}`));
}

export function formatQuestion(q: QuestionView): string {
  return lines([
    `${q.ref} [${q.status}]${q.blocking ? ` ${tx('BLOCKING')}` : ''}${q.task ? ` ${tx('for {task}', { task: q.task })}` : ''}`,
    q.text,
    ...(q.answer ? [tx('Answer ({by}): {answer}', { by: q.answeredBy ?? '', answer: q.answer })] : []),
  ]);
}

export function formatApprovals(as: ApprovalView[], columns = Infinity): string {
  if (as.length === 0) return empty(tx('No pending approvals.'));
  return lines(as.map((a) => sentence(`${a.ref.padEnd(6)} [${a.status}] ${inline(a.summary)}  (${tx('requested by {by}', { by: inline(a.requestedBy) })})`, columns)));
}

export function formatApprovalResult(a: ApprovalView): string {
  const vars = { ref: a.ref, target: a.target };
  if (a.targetType === 'import') {
    return lines([
      a.status === 'approved'
        ? tx('{ref} approved: the records of {target} are written; see "projectbrain phases" and the dashboard.', vars)
        : tx('{ref} rejected: nothing from {target} was written.', vars),
    ]);
  }
  if (a.targetType === 'task') {
    return lines([
      a.status === 'approved'
        ? tx('{ref} approved: {target} is now done.', vars)
        : tx('{ref} rejected: {target} is now back in progress (new evidence round); the reason is kept as a handoff note.', vars),
    ]);
  }
  return lines([a.status === 'approved' ? tx('{ref} approved: {target} is now active.', vars) : tx('{ref} rejected: {target} is now rejected.', vars)]);
}

export function formatApprovalDetail(d: ApprovalDetail, columns = Infinity): string {
  const t = d.target;
  const a = d.approval;
  const body = 'counts' in t ? importLines(t) : 'gate' in t ? taskDetailLines(t) : 'title' in t ? decisionLines(t) : 'severity' in t ? ruleLines(t) : memoryLines(t);
  return lines([
    sentence(`${a.ref} [${a.status}] ${a.action} ${a.target}, ${tx('requested by {by}', { by: inline(a.requestedBy) })}`, columns),
    marksLegend(),
    '',
    ...marked(body, columns),
    ...(d.replaces ? ['', tx('It would replace:'), ...marked(decisionLines(d.replaces), columns)] : []),
    ...(d.replacesMemory ? ['', tx('It would replace:'), ...marked(memoryLines(d.replacesMemory), columns)] : []),
  ]);
}
