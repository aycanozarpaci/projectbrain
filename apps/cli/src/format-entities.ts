import { shown } from './safe-text.js';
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

export function formatImports(list: ImportView[]): string {
  if (list.length === 0) return empty(tx('No import packages.'));
  return lines(list.map((i) => `${i.ref.padEnd(6)} [${i.status}] ${i.title}  (${countLine(i.counts)})`));
}

export function importLines(i: ImportView, maxPhases = 200): string[] {
  const known = i.existing.phases + i.existing.tasks + i.existing.decisions + i.existing.questions;
  return [
    `${i.ref} [${i.status}] ${i.title}`,
    countLine(i.counts),
    ...(known > 0 ? [tx('Already imported earlier (these are updated, not added): {counts}', { counts: countLine(i.existing) })] : []),
    tx('Read from {n} files', { n: i.sources.length }),
    '',
    ...i.phases.slice(0, maxPhases).map(
      (p) => `${STATE_MARK[p.state] ?? ' '} ${p.key.padEnd(6)} ${p.name}${p.tasks ? `  (${p.done}/${p.tasks})` : ''}${p.stateNote ? `  — ${p.stateNote}` : ''}${p.existing ? `  ${tx('(update)')}` : ''}`,
    ),
    ...(i.phases.length > maxPhases ? [tx('…and {n} more phases', { n: i.phases.length - maxPhases })] : []),
  ];
}

export function formatImport(i: ImportView): string {
  return lines(importLines(i));
}

export function formatDecisions(ds: DecisionView[]): string {
  if (ds.length === 0) return empty(tx('No decisions.'));
  return lines(ds.map((d) => `${d.ref.padEnd(6)} [${d.status}] ${d.title}${d.supersedes ? `  (${tx('supersedes {ref}', { ref: d.supersedes })})` : ''}`));
}

const proposedBy = (by: string, at: string, version: number) => tx('Proposed by {by} at {at}; version {version}', { by, at, version });

export function formatDecision(d: DecisionView): string {
  return lines([
    `${d.ref} [${d.status}, ${d.verification}] ${d.title}`,
    tx('Decision: {text}', { text: d.decision }),
    ...(d.context ? [tx('Context: {text}', { text: d.context })] : []),
    ...(d.consequences ? [tx('Consequences: {text}', { text: d.consequences })] : []),
    ...(d.supersedes ? [tx('Supersedes: {ref}', { ref: d.supersedes })] : []),
    ...(d.supersededBy ? [tx('Superseded by: {ref}', { ref: d.supersededBy })] : []),
    proposedBy(d.proposedBy, d.createdAt, d.version),
  ]);
}

export function formatRules(rs: RuleView[]): string {
  if (rs.length === 0) return empty(tx('No rules.'));
  return lines(rs.map((r) => `${r.ref.padEnd(6)} [${r.status}] ${r.severity.toUpperCase()}${r.scope ? ` (${r.scope})` : ''}: ${r.text}`));
}

export function formatRule(r: RuleView): string {
  return lines([
    `${r.ref} [${r.status}, ${r.verification}] ${r.severity}${r.scope ? `, ${tx('scope: {scope}', { scope: r.scope })}` : ''}`,
    r.text,
    proposedBy(r.proposedBy, r.createdAt, r.version),
  ]);
}

export function formatMemoryList(ms: MemoryView[]): string {
  if (ms.length === 0) return empty(tx('No memory entries.'));
  return lines(ms.map((m) => `${m.ref.padEnd(6)} [${m.status}] ${m.kind}: ${m.summary}`));
}

export function formatMemory(m: MemoryView): string {
  return lines([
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
  ]);
}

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

export function taskDetailLines(d: TaskDetail): string[] {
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
    ...(d.evidence.length ? [tx('Evidence:'), ...d.evidence.map(evidenceLine)] : []),
    ...(t.status === 'done' ? [] : d.gate.passed ? [tx('Gate: ready to finish.')] : [tx('Gate: not yet finishable:'), ...d.gate.unmet.map((u) => `  - ${translateText(u)}`)]),
    tx('Created by {by} at {at}', { by: t.createdBy, at: t.createdAt }),
  ];
}

export function formatTaskDetail(d: TaskDetail): string {
  return lines(taskDetailLines(d));
}

function evidenceLine(e: EvidenceView): string {
  const criteria = e.criteria ? ` (${tx('criteria {list}', { list: e.criteria.join(', ') })})` : '';
  const earlier = e.current ? '' : ` [${tx('earlier round')}]`;
  return `  ${e.ref} ${e.kind}${criteria}${earlier} ${tx('by {by}', { by: e.createdBy })}: ${e.summary}`;
}

export function formatEvidence(e: EvidenceView): string {
  return lines([tx('Recorded {ref} for {task} (round {round}).', { ref: e.ref, task: e.task, round: e.round }), evidenceLine(e)]);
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

export function formatApprovals(as: ApprovalView[]): string {
  if (as.length === 0) return empty(tx('No pending approvals.'));
  return lines(as.map((a) => `${a.ref.padEnd(6)} [${a.status}] ${shown(a.summary)}  (${tx('requested by {by}', { by: shown(a.requestedBy) })})`));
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

export function approvalDetailLines(d: ApprovalDetail): string[] {
  const t = d.target;
  const body = 'counts' in t ? formatImport(t) : 'gate' in t ? lines(taskDetailLines(t)) : 'title' in t ? formatDecision(t) : 'severity' in t ? formatRule(t) : formatMemory(t);
  const a = d.approval;
  return [
    `${a.ref} [${a.status}] ${a.action} ${a.target}, ${tx('requested by {by}', { by: a.requestedBy })}`,
    '',
    body.trimEnd(),
    ...(d.replaces ? ['', tx('It would replace:'), formatDecision(d.replaces).trimEnd()] : []),
  ];
}

export function formatApprovalDetail(d: ApprovalDetail): string {
  return lines(approvalDetailLines(d).map(shown));
}
