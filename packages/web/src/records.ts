import {
  ANSWER_DAYS,
  answerReaders,
  getDecision,
  getHandoff,
  getMemoryEntry,
  getPhase,
  getQuestion,
  getRule,
  getSummary,
  getTask,
  listAuthors,
  listPhases,
  originsOf,
  pageDecisions,
  pageEvents,
  pageHandoffs,
  pageMemory,
  pageQuestions,
  pageRules,
  PAGE_MAX,
  activityByDay,
  type EventView,
  type ProjectContext,
} from '@projectbrain/core';
import {
  LIFECYCLE_STATUSES,
  MEMORY_KINDS,
  parseRef,
  RULE_SEVERITIES,
  type HandoffView,
  type LifecycleStatus,
  type MemoryKind,
  type MemoryView,
  type QuestionView,
  type RuleSeverity,
} from '@projectbrain/shared';
import { dayKey, dayLabel, lastDays, timeChart } from './charts.js';
import { tell } from './events.js';
import { html, type Html } from './html.js';
import { M, statusLabel } from './i18n.js';
import { icon } from './icons.js';
import { emptyList, isFiltered, listBar, listHref, pager, pageRequest, readList, statusOptions, type FilterField, type QuickFilter } from './lists.js';
import { agentAvatar, agentName, cmd, num, page, pill, projectPage, taskHref, time, when, type ApprovalPanel, type PageKey, type ProjectLink } from './shell.js';

/** Decisions, rules, memory, questions, handoff notes and the journal: a list and a page for each record. */

const INSTRUCTION_FILE_KEY = 'agents.instructions@';
const NO_PARAMS = new URLSearchParams();

/** Who wrote it, with their mark. */
const byline = (actor: string): Html => html`<span class="by">${actor.startsWith('agent:') ? agentAvatar(actor, 'xs') : ''}<span>${personName(actor)}</span></span>`;

/** "agent:codex" as codex, a person as "You", a scan as "project scan". */
export function personName(actor: string): string {
  const m = M();
  if (actor.startsWith('agent:')) return agentName(actor);
  if (/^(cli|ui):/.test(actor)) return m.overview.feed.you;
  if (/^(discovery|freshness)/.test(actor)) return m.record.scan;
  if (actor.startsWith('import:')) return m.record.plan;
  return actor;
}

const authorOptions = (ctx: ProjectContext, list: Parameters<typeof listAuthors>[1]): Array<[string, string]> => {
  const all = listAuthors(ctx, list);
  // Two actors can share a short name ("cli:user" and "ui:user"); then the full one is shown.
  return all.map((a) => [a, all.filter((b) => personName(b) === personName(a)).length > 1 ? `${personName(a)} (${a})` : personName(a)]);
};

const prop = (label: string, value: Html | string): Html => html`<dt>${label}</dt><dd>${value}</dd>`;

/** A record's own page: its text on the left, its facts on the right. */
function recordPage(ctx: ProjectContext, p: ProjectLink, key: PageKey, ref: string, title: string, main: Html, props: Html): Html {
  const m = M();
  const home = m.sub[key as keyof typeof m.sub] ?? key;
  return projectPage(
    ctx,
    p,
    key,
    title,
    html`<div class="issue"><div class="issue-main">${main}</div><aside class="card details"><h2>${m.detail.title}</h2><dl class="props">${props}</dl></aside></div>`,
    { trail: [[home, page(p, key)], [ref, null]] },
  );
}

/** Where an imported record came from: its phase and its file. */
function originProps(ctx: ProjectContext, p: ProjectLink, kind: 'decision' | 'question', id: number): Html | '' {
  const o = originsOf(ctx, kind, [id]).get(id);
  if (o === undefined) return '';
  const m = M();
  return html`${o.phase ? prop(m.detail.phase, o.phaseId === null ? o.phase : html`<a href="${page(p, 'phases')}/P-${o.phaseId}">${getPhase(ctx, o.phaseId).name}</a>`) : ''}${o.source ? prop(m.phases.source, html`<code>${o.source}</code>`) : ''}`;
}

const block = (title: string, text: string | null): Html | '' => (text ? html`<h2>${title}</h2><div class="card"><div class="text">${text}</div></div>` : '');

/** The status tabs every lifecycle list shares: everything, what applies now, what waits, what is old. */
function lifecycleTabs(counts: Partial<Record<LifecycleStatus, number>>, all: number): QuickFilter {
  const m = M();
  return {
    name: 'status',
    label: m.detail.status,
    options: [
      ['', m.list.all, all],
      ['active', m.list.inForce, counts.active ?? 0],
      ['proposed', m.list.proposed, counts.proposed ?? 0],
    ],
  };
}

/** The other statuses, behind the filter button. */
const olderStatuses = (): FilterField => ({ name: 'was', label: M().list.otherStatus, kind: 'select', options: statusOptions(LIFECYCLE_STATUSES.filter((s) => s !== 'active' && s !== 'proposed')) });
const statusesOf = (values: Record<string, string>): LifecycleStatus[] | undefined => {
  const one = values['was'] || values['status'];
  return one ? [one as LifecycleStatus] : undefined;
};

// -- decisions --------------------------------------------------------------------

export function decisionsPage(ctx: ProjectContext, p: ProjectLink, params: URLSearchParams = NO_PARAMS): Html {
  const mm = M();
  const m = mm.decisions;
  const path = page(p, 'decisions');
  const fields: FilterField[] = [olderStatuses(), { name: 'by', label: mm.list.by, kind: 'select', options: authorOptions(ctx, 'decisions') }];
  const tabs0 = lifecycleTabs({}, 0);
  const s = readList(params, fields, tabs0);
  const r = pageDecisions(ctx, { text: s.text, statuses: statusesOf(s.values), by: s.values['by'] }, pageRequest(s));
  const tabs = lifecycleTabs(r.counts, r.all);
  const rows = r.items.map(
    (d) => html`<tr id="${d.ref}" class="${d.status}"><td class="ref">${d.ref}</td><td class="cell-main"><a class="cell-title" href="${path}/${d.ref}">${d.title}</a>${d.decision && d.decision !== d.title ? html`<div class="cell-sub">${d.decision}</div>` : ''}</td><td>${pill(d.status)}</td><td class="opt">${byline(d.proposedBy)}</td><td class="opt nowrap">${time(d.createdAt)}</td></tr>`,
  );
  return projectPage(
    ctx,
    p,
    'decisions',
    mm.sub.decisions,
    r.all === 0
      ? html`<p class="empty">${m.none}</p>`
      : html`${listBar(path, s, m.search, fields, tabs)}
${rows.length ? html`<div class="scroll rows"><table><thead><tr><th>${m.ref}</th><th>${m.decision}</th><th>${mm.detail.status}</th><th class="opt">${mm.list.by}</th><th class="opt">${mm.list.when}</th></tr></thead><tbody>${rows}</tbody></table></div>${pager(path, s, r, tabs)}` : emptyList(path, isFiltered(s, fields) || Boolean(s.values['status']), m.none)}`,
    { sub: mm.about.decisions },
  );
}

export function decisionPage(ctx: ProjectContext, p: ProjectLink, id: number): Html {
  const mm = M();
  const d = getDecision(ctx, id);
  const m = mm.decisions;
  const linked = (ref: string) => html`<a href="${page(p, 'decisions')}/${ref}">${ref}</a>`;
  return recordPage(
    ctx,
    p,
    'decisions',
    d.ref,
    d.title,
    html`${d.supersededBy ? html`<div class="card attn">${m.oldNote} ${linked(d.supersededBy)}</div>` : ''}<h2>${m.decision}</h2><div class="card"><div class="text lead">${d.decision}</div></div>${block(m.why, d.context)}${block(m.effects, d.consequences)}`,
    html`${prop(mm.detail.status, pill(d.status))}${prop(mm.list.by, byline(d.proposedBy))}${prop(mm.detail.created, when(d.createdAt))}${prop(mm.detail.updated, when(d.updatedAt))}${d.supersedes ? prop(m.replacesLabel, linked(d.supersedes)) : ''}${d.supersededBy ? prop(m.replacedLabel, linked(d.supersededBy)) : ''}${originProps(ctx, p, 'decision', id)}`,
  );
}

// -- rules ------------------------------------------------------------------------

export function rulesPage(ctx: ProjectContext, p: ProjectLink, params: URLSearchParams = NO_PARAMS): Html {
  const mm = M();
  const m = mm.rules;
  const path = page(p, 'rules');
  const fields: FilterField[] = [
    { name: 'severity', label: m.severity, kind: 'select', options: statusOptions(RULE_SEVERITIES) },
    olderStatuses(),
    { name: 'by', label: mm.list.by, kind: 'select', options: authorOptions(ctx, 'rules') },
  ];
  const s = readList(params, fields, lifecycleTabs({}, 0));
  const r = pageRules(ctx, { text: s.text, statuses: statusesOf(s.values), severity: (s.values['severity'] || undefined) as RuleSeverity | undefined, by: s.values['by'] }, pageRequest(s));
  const tabs = lifecycleTabs(r.counts, r.all);
  const rows = r.items.map(
    (x) => html`<tr id="${x.ref}" class="${x.status}"><td class="ref">${x.ref}</td><td class="cell-main"><a class="cell-title" href="${path}/${x.ref}">${x.text}</a>${x.scope ? html`<div class="cell-sub">${m.onlyIn(x.scope)}</div>` : ''}</td><td>${x.severity === 'mandatory' ? pill('mandatory') : html`<span class="muted">${statusLabel(x.severity)}</span>`}</td><td>${pill(x.status)}</td><td class="opt">${byline(x.proposedBy)}</td><td class="opt nowrap">${time(x.createdAt)}</td></tr>`,
  );
  return projectPage(
    ctx,
    p,
    'rules',
    mm.sub.rules,
    r.all === 0
      ? html`<p class="empty">${m.none}</p>`
      : html`${listBar(path, s, m.search, fields, tabs)}
${rows.length ? html`<div class="scroll rows"><table><thead><tr><th>${m.ref}</th><th>${m.rule}</th><th>${m.severity}</th><th>${m.status}</th><th class="opt">${mm.list.by}</th><th class="opt">${mm.list.when}</th></tr></thead><tbody>${rows}</tbody></table></div>${pager(path, s, r, tabs)}` : emptyList(path, isFiltered(s, fields) || Boolean(s.values['status']), m.none)}`,
    { sub: mm.about.rules },
  );
}

export function rulePage(ctx: ProjectContext, p: ProjectLink, id: number): Html {
  const mm = M();
  const m = mm.rules;
  const x = getRule(ctx, id);
  return recordPage(
    ctx,
    p,
    'rules',
    x.ref,
    x.ref,
    html`<h2>${m.rule}</h2><div class="card"><div class="text lead">${x.text}</div></div><p class="hint">${x.severity === 'mandatory' ? m.mandatoryMeans : m.advisoryMeans}</p>`,
    html`${prop(mm.detail.status, pill(x.status))}${prop(m.severity, x.severity === 'mandatory' ? pill('mandatory') : statusLabel(x.severity))}${prop(m.scope, x.scope ?? m.everywhere)}${prop(mm.list.by, byline(x.proposedBy))}${prop(mm.detail.created, when(x.createdAt))}${prop(mm.detail.updated, when(x.updatedAt))}`,
  );
}

// -- memory -----------------------------------------------------------------------

const memoryRow = (path: string, x: MemoryView): Html => {
  const m = M().memory;
  const from = x.sources.length ? x.sources.map((s) => s.path).join(', ') : '';
  return html`<tr id="${x.ref}" class="${x.status}"><td class="ref">${x.ref}</td><td class="cell-main"><a class="cell-title" href="${path}/${x.ref}">${x.summary}</a>${from ? html`<div class="cell-sub">${m.from(from)}</div>` : ''}</td><td class="opt">${m.kinds[x.kind] ?? x.kind}</td><td>${pill(x.status)}</td><td class="opt">${byline(x.provenance)}</td><td class="opt nowrap">${time(x.updatedAt)}</td></tr>`;
};

export function memoryPage(ctx: ProjectContext, p: ProjectLink, params: URLSearchParams = NO_PARAMS): Html {
  const mm = M();
  const m = mm.memory;
  const path = page(p, 'memory');
  const fields: FilterField[] = [
    { name: 'kind', label: m.kind, kind: 'select', options: MEMORY_KINDS.map((k) => [k, m.kinds[k] ?? k]) },
    { name: 'by', label: mm.list.by, kind: 'select', options: authorOptions(ctx, 'memory') },
  ];
  const tabsWith = (c: Partial<Record<LifecycleStatus, number>>, all: number): QuickFilter => ({
    name: 'status',
    label: m.status,
    options: [
      ['current', m.current, (c.proposed ?? 0) + (c.active ?? 0) + (c.stale ?? 0)],
      ['stale', m.stale, c.stale ?? 0],
      ['proposed', m.proposed, c.proposed ?? 0],
      ['all', m.all, all],
    ],
  });
  const s = readList(params, fields, tabsWith({}, 0));
  const status = s.values['status'];
  const statuses: LifecycleStatus[] | undefined = status === 'all' ? undefined : status === 'current' ? ['proposed', 'active', 'stale'] : [status as LifecycleStatus];
  const filtered = isFiltered(s, fields);
  // Agent instruction files are many and the agents read them anyway: fold them away, unless the
  // person looks for something.
  const split = !filtered;
  const query = { text: s.text, statuses, kind: (s.values['kind'] || undefined) as MemoryKind | undefined, by: s.values['by'] };
  const r = pageMemory(ctx, { ...query, ...(split ? { keyPrefix: { not: INSTRUCTION_FILE_KEY } } : {}) }, pageRequest(s));
  const files = split ? pageMemory(ctx, { statuses, keyPrefix: { is: INSTRUCTION_FILE_KEY } }, { limit: 50 }) : null;
  const tabs = tabsWith(r.counts, r.all);
  const head = html`<thead><tr><th>${m.ref}</th><th>${m.entry}</th><th class="opt">${m.kind}</th><th>${m.status}</th><th class="opt">${mm.list.source}</th><th class="opt">${mm.list.when}</th></tr></thead>`;
  return projectPage(
    ctx,
    p,
    'memory',
    mm.sub.memory,
    html`<ul class="explain">${m.explain.map(([title, text]) => html`<li><strong>${title}</strong><p>${text}</p></li>`)}</ul>
${listBar(path, s, m.search, fields, tabs)}
${r.items.length ? html`<div class="scroll rows"><table>${head}<tbody>${r.items.map((x) => memoryRow(path, x))}</tbody></table></div>${pager(path, s, r, tabs)}` : emptyList(path, filtered, m.none)}
${files && files.total
    ? html`<details class="card"><summary>${m.instructions(files.total)}</summary>
<div class="scroll rows"><table>${head}<tbody>${files.items.map((x) => memoryRow(path, x))}</tbody></table></div>${files.total > files.items.length ? html`<p class="small muted">${mm.phases.untrackedMore(files.total - files.items.length)}</p>` : ''}</details>`
    : ''}`,
    { sub: mm.about.memory },
  );
}

export function memoryEntryPage(ctx: ProjectContext, p: ProjectLink, id: number): Html {
  const mm = M();
  const m = mm.memory;
  const x = getMemoryEntry(ctx, id);
  const value = x.value === null ? '' : typeof x.value === 'string' ? x.value : JSON.stringify(x.value, null, 2);
  return recordPage(
    ctx,
    p,
    'memory',
    x.ref,
    x.ref,
    html`${x.status === 'stale' ? html`<div class="card attn">${m.staleMeans}</div>` : ''}<h2>${m.entry}</h2><div class="card"><div class="text lead">${x.summary}</div>${value ? html`<pre>${value}</pre>` : ''}</div>
${x.sources.length ? html`<h2>${m.sources}</h2><div class="card"><ul class="plain">${x.sources.map((s) => html`<li><code>${s.path}</code></li>`)}</ul><p class="hint">${m.sourcesHint}</p></div>` : ''}`,
    html`${prop(mm.detail.status, pill(x.status))}${prop(m.kind, m.kinds[x.kind] ?? x.kind)}${prop(mm.list.source, byline(x.provenance))}${x.key ? prop(mm.phases.key, html`<code>${x.key}</code>`) : ''}${prop(mm.detail.created, when(x.createdAt))}${prop(mm.detail.updated, when(x.updatedAt))}${x.supersededBy ? prop(mm.decisions.replacedLabel, html`<a href="${page(p, 'memory')}/${x.supersededBy}">${x.supersededBy}</a>`) : ''}`,
  );
}

// -- questions --------------------------------------------------------------------

/** A question without the "F44: " prefix an import puts in front, when it is shown under its phase. */
export const questionText = (text: string, phaseKey: string | null): string => (phaseKey && text.startsWith(`${phaseKey}: `) ? text.slice(phaseKey.length + 2) : text);

type PhaseChip = { key: string; ref: string; name: string } | undefined;

/** What the question holds up or belongs to: its task and its phase, as links (`aside`: in a new tab, to look something up while answering). */
function questionLinks(ctx: ProjectContext, p: ProjectLink, q: QuestionView, phase: PhaseChip, aside = false): Html {
  const m = M().questions;
  const tab = aside ? html` target="_blank" rel="noopener"` : '';
  let task: Html | '' = '';
  if (q.task) {
    let title = '';
    try {
      title = getTask(ctx, parseRef(q.task, 'task').id).title;
    } catch {
      title = '';
    }
    task = html`<span class="ask-link">${q.blocking && q.status === 'open' ? m.holds : m.about} <a class="chip" href="${taskHref(p, q.task)}"${tab}>${q.task}${title ? ` ${title}` : ''}</a></span>`;
  }
  return html`${task}${phase ? html`<a class="chip" href="${page(p, 'phases')}/${phase.ref}"${tab}>${phase.key} · ${phase.name}</a>` : ''}`;
}

/** The deck at this question: one card at a time, with the place to answer it. */
export const deckHref = (p: ProjectLink, card = 'first'): string => `${page(p, 'questions')}?card=${card}`;

/** Who asks and what, the same on a page and in the deck. */
const askHead = (p: ProjectLink, q: QuestionView, aside = false): Html =>
  html`<header class="ask-head">${agentAvatar(q.createdBy)}<span><strong>${personName(q.createdBy)}</strong> ${M().questions.asks}</span><span class="muted">${time(q.createdAt)}</span><a class="${q.blocking ? 'turn' : 'ref'}" href="${page(p, 'questions')}/${q.ref}"${aside ? html` target="_blank" rel="noopener"` : ''}>${q.ref}</a></header>`;

/** An open question: who asks, the question itself, what waits for it, and the way to answer it. */
export function askCard(ctx: ProjectContext, p: ProjectLink, q: QuestionView, phase: PhaseChip, panel: ApprovalPanel | undefined): Html {
  const mm = M();
  const reply =
    panel?.signedIn === true
      ? html`<div class="ask-answer"><a class="button primary" href="${deckHref(p, q.ref)}">${mm.deck.answer}</a></div>`
      : html`<div class="ask-answer"><span>${mm.questions.howToAnswer}</span><code>${cmd(p, `questions answer ${q.ref} "${mm.questions.yourAnswer}"`)}</code></div>`;
  return html`<article class="ask${q.blocking ? ' blocking' : ''}" id="${q.ref}">
${askHead(p, q)}
<div class="q-text">${questionText(q.text, phase?.key ?? null)}</div>
<div class="q-meta">${questionLinks(ctx, p, q, phase)}</div>
${reply}</article>`;
}

/** Every open question in the order of the list, which is the order of the deck. */
export function openQuestions(ctx: ProjectContext): QuestionView[] {
  const out: QuestionView[] = [];
  for (let n = 1, pages = 1; n <= pages; n++) {
    const r = pageQuestions(ctx, { statuses: ['open'] }, { limit: PAGE_MAX, page: n });
    out.push(...r.items);
    pages = r.pages;
  }
  return out;
}

/** The card after (or before) this one; round the end, so a skipped question comes back. Null when it was the only one. */
export function cardBeside(open: readonly QuestionView[], ref: string, step: 1 | -1): string | null {
  const others = open.filter((q) => q.ref !== ref);
  if (others.length === 0) return null;
  const at = open.findIndex((q) => q.ref === ref);
  return at === -1 ? others[0]!.ref : open[(at + step + open.length) % open.length]!.ref;
}

export interface DeckState {
  /** The question to show; the first one when it is not open (any more). */
  card: string;
  /** The question answered just before. */
  saved: string | null;
  failed: string | null;
  /** Which way the person just went, for the movement of the cards; null when the deck was opened. */
  way: 'next' | 'back' | null;
  /** What was typed for a question and not sent yet. */
  draft: (ref: string) => string;
}

/** With so many cards or fewer, each has its mark above the deck. */
const DECK_MARKS = 16;

/**
 * The open questions as a deck in the middle of the screen: one card, its answer box, and a way to
 * the next one. Every way out is a button of the same form, so half an answer is kept on the server
 * and is there when the card comes back; no script is needed.
 */
export function questionDeck(ctx: ProjectContext, p: ProjectLink, panel: ApprovalPanel, state: DeckState): Html {
  const mm = M();
  const m = mm.deck;
  const open = openQuestions(ctx);
  const saved = state.saved ? html`<p class="deck-saved" role="status">${icon('check')}<span>${m.saved(state.saved)}</span><a href="${page(p, 'questions')}/${state.saved}?sent=1">${m.see}</a></p>` : '';
  const problem = state.failed ? html`<p class="deck-problem" role="alert">${state.failed}</p>` : '';
  const frame = (top: Html | '', inner: Html): Html => html`<div class="scrim" aria-hidden="true"></div><dialog class="deck${state.way ? ' moved' : ''}${state.way === 'back' ? ' back' : ''}" open aria-modal="true" aria-labelledby="deck-title">${top}${inner}</dialog>`;
  if (open.length === 0) {
    return frame('', html`<div class="deck-table"><div class="deck-card done">${problem}${icon('check-check')}<h2 id="deck-title">${mm.questions.noneOpen}</h2><p>${state.saved ? mm.ask.sent : ''}</p>
<div class="deck-actions"><a class="button primary" href="/p/${p.uid}">${m.toOverview}</a><a class="button" href="${page(p, 'questions')}?show=answered">${mm.questions.seeAnswered}</a></div></div></div>`);
  }
  const at = Math.max(0, open.findIndex((q) => q.ref === state.card));
  const q = open[at]!;
  const several = open.length > 1;
  const id = parseRef(q.ref, 'question').id;
  const o = originsOf(ctx, 'question', [id]).get(id);
  const phase = o?.phase && o.phaseId !== null ? { key: o.phase, ref: `P-${o.phaseId}`, name: getPhase(ctx, o.phaseId).name } : undefined;
  const go = (to: 'prev' | 'next' | 'close', cls: string, label: string, inner: Html | string): Html => html`<button class="${cls}" form="deck-form" name="go" value="${to}" formnovalidate${inner === label ? '' : html` title="${label}" aria-label="${label}"`}>${inner}</button>`;
  return frame(
    html`<header class="deck-top"><p id="deck-title">${m.of(num(at + 1), num(open.length))}</p>${several && open.length <= DECK_MARKS ? html`<ol class="deck-marks" aria-hidden="true">${open.map((x, i) => html`<li class="${i === at ? 'here' : ''}"></li>`)}</ol>` : ''}${go('close', 'deck-close', m.close, icon('x'))}</header>`,
    html`<div class="deck-table">${several ? go('prev', 'deck-go prev', m.previous, icon('chevron-left')) : ''}
<div class="deck-pile${open.length > 2 ? ' three' : several ? ' two' : ''}"><article class="deck-card">${askHead(p, q, true)}
<div class="q-text">${questionText(q.text, phase?.key ?? null)}</div>
<div class="q-meta">${questionLinks(ctx, p, q, phase, true)}</div>${problem}
<form class="reply" id="deck-form" method="post" action="${page(p, 'questions')}"><input type="hidden" name="challenge" value="${panel.challenge(p, new Map([[q.ref, String(q.version)]]))}"><input type="hidden" name="ref" value="${q.ref}">
<textarea name="answer" rows="4" maxlength="5000" required autofocus placeholder="${mm.ask.placeholder}" aria-label="${mm.ask.label(q.ref)}">${state.draft(q.ref)}</textarea></form>
<div class="deck-actions"><button class="deck-save" form="deck-form">${several ? m.saveNext : m.save}${icon(several ? 'arrow-right' : 'check')}</button>${several ? go('next', 'deck-pass', m.pass, m.pass) : ''}</div>
<p class="deck-note">${mm.ask.reaches(personName(q.createdBy))}</p></article>${state.way ? html`<span class="deck-gone" aria-hidden="true"></span>` : ''}</div>
${several ? go('next', 'deck-go next', m.next, icon('chevron-right')) : ''}</div>${saved}`,
  );
}

/** An answered question with the start of its answer, so it can be read without opening it. */
function answeredRow(p: ProjectLink, q: QuestionView, phase: PhaseChip): Html {
  const m = M().questions;
  const plan = (q.answeredBy ?? '').startsWith('import:');
  return html`<li id="${q.ref}"><a class="qa" href="${page(p, 'questions')}/${q.ref}"><span class="ref">${q.ref}</span><span class="qa-body"><span class="qa-text">${questionText(q.text, phase?.key ?? null)}</span>${q.answer ? html`<span class="qa-excerpt">${q.answer}</span>` : ''}
<span class="qa-meta">${q.status === 'closed' ? m.closedNote : plan ? m.fromPlan : html`${m.answeredBy(personName(q.answeredBy ?? '?'))}, ${time(q.updatedAt)}`}${phase ? html` · ${phase.key} ${phase.name}` : ''}</span></span></a></li>`;
}

export function questionsPage(ctx: ProjectContext, p: ProjectLink, params: URLSearchParams = NO_PARAMS, panel?: ApprovalPanel, deck?: Html): Html {
  const mm = M();
  const m = mm.questions;
  const path = page(p, 'questions');
  const phases = new Map(listPhases(ctx).filter((ph) => ph.key !== null).map((ph) => [ph.key!, { key: ph.key!, ref: ph.ref, name: ph.name }]));
  const fields: FilterField[] = [
    { name: 'blocking', label: m.effect, kind: 'select', options: [['1', m.onlyBlocking]] },
    { name: 'by', label: m.askedBy, kind: 'select', options: authorOptions(ctx, 'questions') },
    ...(phases.size ? [{ name: 'phase', label: mm.detail.phase, kind: 'select' as const, options: [...phases.values()].map((ph): [string, string] => [ph.key, `${ph.key} ${ph.name}`]) }] : []),
  ];
  const tabsWith = (open: number, answered: number): QuickFilter => ({ name: 'show', label: mm.detail.status, options: [['open', m.openTab, open], ['answered', m.answeredTab, answered]] });
  const s = readList(params, fields, tabsWith(0, 0));
  const open = s.values['show'] === 'open';
  const r = pageQuestions(ctx, { text: s.text, statuses: open ? ['open'] : ['answered', 'closed'], blocking: s.values['blocking'] === '1', by: s.values['by'], phaseKey: s.values['phase'] }, pageRequest(s));
  const nOpen = r.counts.open ?? 0;
  const nAnswered = r.all - nOpen;
  const tabs = tabsWith(nOpen, nAnswered);
  const sub = html`${mm.about.questions}${r.all ? html` <span class="nowrap">${m.sub(nOpen, nAnswered)}${mm.common.stop}</span>` : ''}`;
  if (r.all === 0) return projectPage(ctx, p, 'questions', mm.sub.questions, html`<p class="empty">${m.none}</p>`, { sub, ...(deck ? { dialog: deck } : {}) });
  const origins = originsOf(ctx, 'question', r.items.map((q) => parseRef(q.ref).id));
  const phaseOf = (q: QuestionView): PhaseChip => phases.get(origins.get(parseRef(q.ref).id)?.phase ?? '');
  const filtered = isFiltered(s, fields);
  const start = open && panel?.signedIn === true && nOpen > 0 ? html`<p class="deck-start"><a class="deck-open" href="${deckHref(p)}">${icon('layers')}${mm.hero.answer(num(nOpen), nOpen === 1)}</a><span>${mm.deck.about}</span></p>` : '';
  const list = !r.items.length
    ? emptyList(path, filtered, open ? html`${m.noneOpen}${nAnswered ? html` <a href="${listHref(path, s, { show: 'answered' }, tabs)}">${m.seeAnswered}</a>` : ''}` : m.noneAnswered)
    : open
      ? html`<div class="asks">${r.items.map((q) => askCard(ctx, p, q, phaseOf(q), panel))}</div>`
      : html`<ul class="qa-list card flush">${r.items.map((q) => answeredRow(p, q, phaseOf(q)))}</ul>`;
  return projectPage(ctx, p, 'questions', mm.sub.questions, html`${start}${listBar(path, s, m.search, fields, tabs)}${list}${pager(path, s, r, tabs)}`, { sub, ...(deck ? { dialog: deck } : {}) });
}

/** Where an answer is: read by these agents, or still on its way to them. */
function answerWay(ctx: ProjectContext, q: QuestionView): Html | '' {
  if (q.status !== 'answered' || !/^(cli|ui):/.test(q.answeredBy ?? '')) return '';
  const m = M().ask;
  const readers = answerReaders(ctx, parseRef(q.ref, 'question').id);
  if (readers.length > 0) return html`<ul class="way read">${readers.map((r) => html`<li>${icon('check-check')}${agentAvatar(r.actor, 'xs')}<span>${m.read(agentName(r.actor))}</span> <span class="muted">${time(r.at)}</span></li>`)}</ul>`;
  return Date.now() - new Date(q.updatedAt).getTime() > ANSWER_DAYS * 86_400_000 ? '' : html`<p class="way">${icon('check')}<span>${m.sent}</span></p>`;
}

export function questionPage(ctx: ProjectContext, p: ProjectLink, id: number, panel?: ApprovalPanel): Html {
  const mm = M();
  const m = mm.questions;
  const q = getQuestion(ctx, id);
  const o = originsOf(ctx, 'question', [id]).get(id);
  const phaseName = o?.phase && o.phaseId !== null ? { key: o.phase, ref: `P-${o.phaseId}`, name: getPhase(ctx, o.phaseId).name } : undefined;
  const text = questionText(q.text, phaseName?.key ?? null);
  const main =
    q.status === 'open'
      ? askCard(ctx, p, q, phaseName, panel)
      : html`<div class="thread"><section class="said-q">${agentAvatar(q.createdBy)}<div><h2>${m.question}</h2><div class="text lead">${text}</div></div></section>${
          q.answer ? html`<section class="said-a"><h2>${m.answer}</h2><div class="text lead">${q.answer}</div></section>${answerWay(ctx, q)}` : html`<p class="empty">${m.closedNote}</p>`
        }</div>`;
  return recordPage(
    ctx,
    p,
    'questions',
    q.ref,
    q.ref,
    main,
    html`${prop(mm.detail.status, pill(q.status))}${prop(m.effect, q.blocking ? m.blocks : m.blocksNot)}${prop(m.askedBy, byline(q.createdBy))}${prop(mm.detail.created, when(q.createdAt))}${q.answeredBy ? html`${prop(m.answeredByLabel, byline(q.answeredBy))}${prop(mm.detail.updated, when(q.updatedAt))}` : ''}${q.task ? prop(m.task, html`<a href="${taskHref(p, q.task)}">${q.task}</a>`) : ''}${originProps(ctx, p, 'question', id)}`,
  );
}

// -- handoff notes -------------------------------------------------------------------

/** Days as headings over rows that carry only the time of day. */
function byDay<T>(items: T[], at: (x: T) => string): Array<{ day: string; items: T[] }> {
  const out: Array<{ day: string; items: T[] }> = [];
  for (const x of items) {
    const day = dayKey(new Date(at(x)));
    if (out.at(-1)?.day === day) out.at(-1)!.items.push(x);
    else out.push({ day, items: [x] });
  }
  return out;
}
function dayTitle(day: string): string {
  const m = M().list;
  const now = new Date();
  if (day === dayKey(now)) return m.today;
  if (day === dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return m.yesterday;
  return new Date(`${day}T12:00:00`).getFullYear() === now.getFullYear() ? dayLabel(day, true) : new Date(`${day}T12:00:00`).toLocaleDateString(M().locale.date, { dateStyle: 'long' });
}

/** Handoff notes as messages from the agents that wrote them. */
export function messages(p: ProjectLink, notes: HandoffView[], showTask: boolean): Html {
  return html`<div class="messages">${notes.map(
    (n) => html`<article class="msg" id="${n.ref}">${agentAvatar(n.author)}<div class="bubble"><div class="msg-head"><strong class="who">${personName(n.author)}</strong><span class="muted small">${time(n.createdAt)}</span>${showTask && n.task ? html`<a class="chip" href="${taskHref(p, n.task)}">${n.task}</a>` : ''}<a class="ref msg-ref" href="${page(p, 'notes')}/${n.ref}">${n.ref}</a></div>
<div class="msg-text">${n.text}</div></div></article>`,
  )}</div>`;
}

export function notesPage(ctx: ProjectContext, p: ProjectLink, params: URLSearchParams = NO_PARAMS): Html {
  const mm = M();
  const m = mm.notes;
  const path = page(p, 'notes');
  const fields: FilterField[] = [
    { name: 'about', label: m.aboutLabel, kind: 'select', options: [['project', m.aboutProject]] },
    { name: 'by', label: mm.list.by, kind: 'select', options: authorOptions(ctx, 'notes') },
  ];
  const s = readList(params, fields);
  const r = pageHandoffs(ctx, { text: s.text, by: s.values['by'], ...(s.values['about'] === 'project' ? { taskId: null } : {}) }, pageRequest(s));
  const explain = html`<ol class="relay">${m.steps.map(([title, text]) => html`<li><strong>${title}</strong><p>${text}</p></li>`)}</ol>`;
  return projectPage(
    ctx,
    p,
    'notes',
    mm.sub.notes,
    html`${explain}${r.all === 0 ? html`<p class="empty">${m.none}</p>` : html`${listBar(path, s, m.search, fields)}${r.items.length ? byDay(r.items, (n) => n.createdAt).map((g) => html`<h2 class="day-title">${dayTitle(g.day)}</h2>${messages(p, g.items, true)}`) : emptyList(path, isFiltered(s, fields), m.none)}${pager(path, s, r)}`}`,
    { sub: mm.about.notes },
  );
}

export function notePage(ctx: ProjectContext, p: ProjectLink, id: number): Html {
  const mm = M();
  const n = getHandoff(ctx, id);
  return recordPage(
    ctx,
    p,
    'notes',
    n.ref,
    n.ref,
    html`<h2>${mm.notes.note}</h2><div class="card"><div class="text lead">${n.text}</div></div>`,
    html`${prop(mm.list.by, byline(n.author))}${prop(mm.detail.created, when(n.createdAt))}${n.task ? prop(mm.questions.task, html`<a href="${taskHref(p, n.task)}">${n.task}</a>`) : ''}`,
  );
}

// -- journal ---------------------------------------------------------------------------

/** One event as a row: the sentence, its time, and its raw data on demand. */
function eventRow(ctx: ProjectContext, p: ProjectLink, e: EventView): Html {
  const m = M().journal;
  const t = tell(ctx, p, e);
  const data = JSON.stringify(e.payload, null, 2) ?? '';
  return html`<li id="e${e.seq}"><details class="ev-data"><summary class="ev" title="${m.data}">${t.agent ? agentAvatar(e.actor, 'xs') : html`<span class="tl-mark" aria-hidden="true">${icon(t.glyph)}</span>`}<div class="ev-body"><div class="ev-line"><strong>${t.who}</strong> <span>${t.sentence}</span>${t.title ? html` <span class="tl-title">${t.title}</span>` : ''}</div></div><span class="tl-when">${time(e.createdAt)}</span></summary><div class="ev-more"><dl class="facts"><dt>${m.event}</dt><dd><code>${e.type}</code></dd><dt>${m.by}</dt><dd>${e.actor}</dd><dt>${m.when}</dt><dd>${when(e.createdAt)}</dd><dt>${m.number}</dt><dd>${num(e.seq)}</dd></dl>${data && data !== '{}' ? html`<pre>${data.length > 4000 ? `${data.slice(0, 4000)}…` : data}</pre>` : ''}</div></details></li>`;
}

/** Event families a person looks for; each stands for the types that start with it. */
const FAMILIES: Record<string, string[]> = {
  tasks: ['task.', 'handoff.', 'phase.'],
  knowledge: ['decision.', 'rule.', 'memory.', 'question.'],
  approvals: ['approval.', 'import.'],
  system: ['session.', 'discovery.', 'source.', 'agents.', 'project.', 'link.'],
};

export function journalPage(ctx: ProjectContext, p: ProjectLink, params: URLSearchParams = NO_PARAMS): Html {
  const mm = M();
  const m = mm.journal;
  const path = page(p, 'journal');
  const quick: QuickFilter = { name: 'kind', label: m.event, options: [['', mm.list.all], ['tasks', m.kinds.tasks], ['knowledge', m.kinds.knowledge], ['approvals', m.kinds.approvals], ['system', m.kinds.system]] };
  const fields: FilterField[] = [
    { name: 'by', label: m.by, kind: 'select', options: authorOptions(ctx, 'journal') },
    { name: 'from', label: mm.list.from, kind: 'date' },
    { name: 'to', label: mm.list.to, kind: 'date' },
  ];
  const s = readList(params, fields, quick);
  const localDay = (key: string | undefined, plus = 0): string | undefined => {
    if (!key) return undefined;
    const [y, mo, d] = key.split('-').map(Number) as [number, number, number];
    return new Date(y, mo - 1, d + plus).toISOString();
  };
  const r = pageEvents(ctx, { text: s.text, types: FAMILIES[s.values['kind'] ?? ''], by: s.values['by'], from: localDay(s.values['from']), to: localDay(s.values['to'], 1) }, pageRequest(s));
  const summary = getSummary(ctx).journal;
  const counts = new Map(activityByDay(ctx, 30).map((d) => [d.day, d]));
  const chart = timeChart(
    lastDays(30).map((day) => {
      const c = counts.get(day);
      return { day, values: [c?.agents ?? 0, (c?.events ?? 0) - (c?.agents ?? 0)], href: `${path}?from=${day}&to=${day}` };
    }),
    { title: m.chart, series: [m.byAgents, m.byOthers], unit: m.unit },
  );
  return projectPage(
    ctx,
    p,
    'journal',
    mm.sub.journal,
    html`<div class="card chart-card">${chart}<p class="small muted chain">${summary.ok ? html`${pill('ok', m.intact)} ${m.events(num(summary.events))}${M().common.stop} ${m.intactMeans}` : html`${pill('error', m.broken)} ${m.run} <code>${cmd(p, 'doctor')}</code>`}</p></div>
${listBar(path, s, m.search, fields, quick)}
${r.items.length ? byDay(r.items, (e) => e.createdAt).map((g) => html`<h2 class="day-title">${dayTitle(g.day)}</h2><ol class="events card flush">${g.items.map((e) => eventRow(ctx, p, e))}</ol>`) : emptyList(path, isFiltered(s, fields) || Boolean(s.values['kind']), m.none)}
${pager(path, s, r, quick)}`,
    { sub: mm.about.journal },
  );
}


