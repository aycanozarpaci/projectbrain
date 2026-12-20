import { TASK_STATUSES, type FreshnessReport, type InitResult, type JournalReport, type StackSummary, type StatusResult, type TaskStatus } from '@projectbrain/shared';
import { translateText, tx } from './i18n.js';

const list = (items: readonly string[]) => (items.length > 0 ? items.join(', ') : '-');

/** A task status in prose ("3 in progress"); the status values themselves stay as typed on the command line. */
export function statusWord(s: TaskStatus): string {
  const words: Record<TaskStatus, string> = {
    backlog: tx('backlog'),
    ready: tx('ready'),
    in_progress: tx('in progress'),
    blocked: tx('blocked'),
    in_review: tx('in review'),
    done: tx('done'),
  };
  return words[s];
}

/** Pads a label to a width, so translated labels still line up. */
const label = (text: string, width: number) => `${text}:`.padEnd(width);

export function formatStack(stack: StackSummary): string[] {
  const rows: Array<[string, readonly string[]]> = [
    [tx('Languages'), stack.languages],
    [tx('Frameworks'), stack.frameworks],
    [tx('Package managers'), stack.packageManagers],
    [tx('Tools'), stack.tools],
  ];
  const width = Math.max(...rows.map(([l]) => l.length)) + 2;
  return [tx('Stack'), ...rows.map(([l, items]) => `  ${label(l, width)}${list(items)}`)];
}

export function formatInit(r: InitResult): string {
  const f = r.facts;
  const lines = [
    r.created ? tx('ProjectBrain initialized in {root}', { root: r.root }) : tx('ProjectBrain refreshed in {root}', { root: r.root }),
    tx('Database: {path} (local only, kept out of git)', { path: r.database }),
    '',
    ...formatStack(r.stack),
    '',
    tx('Facts:   {captured} captured, {refreshed} refreshed, {unchanged} unchanged, {superseded} superseded, {stale} stale', {
      captured: f.captured,
      refreshed: f.refreshed,
      unchanged: f.unchanged,
      superseded: f.superseded,
      stale: f.stale,
    }),
    tx('Sources: {tracked} tracked, {deleted} deleted', { tracked: r.sources.tracked, deleted: r.sources.deleted }),
  ];
  if (r.skipped.length > 0) {
    lines.push('', tx('Skipped (not read):'));
    for (const s of r.skipped) lines.push(`  ${s.path}  (${s.reason.replace('_', ' ')})`);
  }
  lines.push('', tx('Discovery read only known configuration files and ran no project scripts.'));
  return `${lines.join('\n')}\n`;
}

export function formatFreshness(f: FreshnessReport): string[] {
  if (f.changedSources.length === 0 && f.deletedSources.length === 0 && f.newlyStale.length === 0) {
    return [tx('Freshness: no source changes since the last check')];
  }
  const lines = [tx('Freshness:')];
  if (f.changedSources.length > 0) lines.push(`  ${tx('Changed sources: {list}', { list: f.changedSources.join(', ') })}`);
  if (f.deletedSources.length > 0) lines.push(`  ${tx('Deleted sources: {list}', { list: f.deletedSources.join(', ') })}`);
  for (const s of f.newlyStale) lines.push(`  ${tx('Now stale: {entry} (source {source})', { entry: `${s.ref} ${s.key ?? ''}`.trim(), source: s.source })}`);
  if (f.newlyStale.length > 0) lines.push(`  ${tx('Run "projectbrain init" to re-check discovery facts.')}`);
  return lines;
}

export function formatJournal(j: JournalReport): string {
  if (j.ok) return tx('Journal: ok ({events} events, hash chain intact)', { events: j.events });
  return [
    tx('Journal: BROKEN ({events} events)', { events: j.events }),
    ...j.breaks.map((b) => `  ${tx('event {seq}: {reason}', { seq: b.seq, reason: translateText(b.reason) })}`),
  ].join('\n');
}

export function formatStatus(s: StatusResult): string {
  const m = s.memory;
  const never = tx('never');
  const lines = [
    tx('Project: {name}  ({root})', { name: s.project.name, root: s.project.root }),
    tx('Last init: {init}   Last check: {check}', { init: s.lastInitAt ?? never, check: s.lastCheckAt ?? never }),
    '',
    ...formatStack(s.stack),
    '',
    tx('Memory: {active} active, {stale} stale, {proposed} proposed, {superseded} superseded, {archived} archived, {rejected} rejected', {
      active: m.active,
      stale: m.stale,
      proposed: m.proposed,
      superseded: m.superseded,
      archived: m.archived,
      rejected: m.rejected,
    }),
    ...formatFreshness(s.freshness),
    '',
    tx('Tasks: {counts}', { counts: TASK_STATUSES.map((t) => `${s.tasks[t]} ${statusWord(t)}`).join(', ') }),
    tx('Questions: {open} open ({blocking} blocking)', { open: s.questions.open, blocking: s.questions.blocking }),
    tx('Decisions: {decisions} active   Rules: {rules} active ({mandatory} mandatory)', {
      decisions: s.decisions.active,
      rules: s.rules.active,
      mandatory: s.rules.mandatory,
    }),
    s.approvals.pending > 0
      ? tx('Approvals: {n} pending (run "projectbrain review")', { n: s.approvals.pending })
      : tx('Approvals: {n} pending', { n: s.approvals.pending }),
    formatJournal(s.journal),
  ];
  return `${lines.join('\n')}\n`;
}
