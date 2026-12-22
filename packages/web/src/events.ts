import { getDecision, getQuestion, getRule, getTask, type EventView, type ProjectContext } from '@projectbrain/core';
import { parseRef } from '@projectbrain/shared';
import { html, type Html } from './html.js';
import { M } from './i18n.js';
import type { IconName } from './icons.js';
import { actionLabel, agentName, page, STATUS_ICON, type PageKey, type ProjectLink } from './shell.js';

/** Journal events as sentences: who did what to which record. Used by the feed and the journal. */

const HOME_OF: Record<string, PageKey> = { T: 'tasks', D: 'decisions', R: 'rules', M: 'memory', Q: 'questions', H: 'notes', A: 'approvals', P: 'phases' };

/** The page of a record, by its reference; null for one without a page. */
export function refHref(p: ProjectLink, ref: string): string | null {
  const m = /^([A-Z])-\d+$/.exec(ref);
  const key = m ? HOME_OF[m[1]!] : undefined;
  return key === undefined ? null : `${page(p, key)}/${ref}`;
}

export const refLink = (p: ProjectLink, ref: string): Html => {
  const href = refHref(p, ref);
  return href === null ? html`<span class="ref">${ref}</span>` : html`<a class="ref-link" href="${href}">${ref}</a>`;
};

const ICON_OF: Array<[string, IconName]> = [
  ['task.evidence', 'list-checks'], ['task.created', 'plus'], ['task.', 'square-kanban'], ['handoff.', 'message-square-text'], ['decision.', 'scale'], ['rule.', 'shield-check'],
  ['approval.', 'inbox'], ['question.', 'circle-question-mark'], ['memory.', 'database'], ['phase.', 'layers'], ['import.', 'layers'], ['session.', 'plug'], ['source.', 'file-text'],
  ['discovery.', 'search'], ['link.', 'link'],
];

export interface Told {
  glyph: IconName;
  /** An agent, a person, or ProjectBrain itself. */
  who: string;
  agent: boolean;
  sentence: Html;
  /** The title of what it touched, when it has one. */
  title: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The title of a record; empty when it is gone or has none. */
function titleOf(ctx: ProjectContext, ref: string): string {
  try {
    const { entity, id } = parseRef(ref);
    if (entity === 'task') return getTask(ctx, id).title;
    if (entity === 'decision') return getDecision(ctx, id).title;
    if (entity === 'rule') return getRule(ctx, id).text;
    if (entity === 'question') return getQuestion(ctx, id).text;
  } catch {
    return '';
  }
  return '';
}

export function tell(ctx: ProjectContext, p: ProjectLink, e: EventView): Told {
  const mm = M();
  const f = mm.overview.feed;
  const pl = (typeof e.payload === 'object' && e.payload !== null ? e.payload : {}) as Record<string, unknown>;
  const task = str(pl['task']);
  const ref = e.type === 'task.evidence_added' || e.type === 'handoff.noted' ? task : str(pl['ref']);
  const link = refLink(p, ref);
  let sentence: Html;
  let title = str(pl['reason']) || str(pl['title']) || titleOf(ctx, ref) || str(pl['path']) || str(pl['name']);
  let glyph: IconName = ICON_OF.find(([prefix]) => e.type.startsWith(prefix))?.[1] ?? 'activity';
  switch (e.type) {
    case 'task.created':
      sentence = f.taskCreated(link);
      break;
    case 'task.status_changed': {
      const to = str(pl['to']);
      glyph = STATUS_ICON[to] ?? 'circle';
      sentence = f.taskMoved(link, mm.column[to] ?? to);
      title = titleOf(ctx, ref);
      break;
    }
    case 'task.evidence_added':
      sentence = f.evidence(link);
      break;
    case 'handoff.noted':
      sentence = f.handoff(task ? link : null);
      break;
    case 'decision.proposed':
      sentence = f.decisionProposed(link);
      break;
    case 'decision.approved':
      sentence = f.decisionApproved(link);
      title = titleOf(ctx, ref);
      break;
    case 'decision.rejected':
      sentence = f.decisionRejected(link);
      break;
    case 'rule.proposed':
      sentence = f.ruleProposed(link);
      break;
    case 'rule.approved':
      sentence = f.ruleApproved(link);
      title = titleOf(ctx, ref);
      break;
    case 'rule.rejected':
      sentence = f.ruleRejected(link);
      break;
    case 'import.applied':
      sentence = f.imported(html`<span class="ref">${ref}</span>`, str(pl['title']));
      title = '';
      break;
    case 'memory.stale':
      sentence = f.memoryStale(link, str(pl['source']));
      title = '';
      break;
    default:
      sentence = ref ? html`${actionLabel(e.type)} ${link}` : html`${actionLabel(e.type)}`;
  }
  const agent = e.actor.startsWith('agent:');
  const who = agent ? agentName(e.actor) : /^(cli|ui|user|human)\b/.test(e.actor) ? f.you : f.system;
  return { glyph, who, agent, sentence, title };
}
