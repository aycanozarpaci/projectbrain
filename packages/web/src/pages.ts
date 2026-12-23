import { statSync } from 'node:fs';
import {
  activityByDay,
  agentActivity,
  approvalDigest,
  checkClaudeRegistration,
  customHome,
  getApproval,
  getDecision,
  getPhase,
  getQuestion,
  getSummary,
  getTaskDetail,
  listEvents,
  listHandoffs,
  listPhases,
  nextWork,
  pageApprovals,
  pageQuestions,
  phaseItems,
  phaseTasks,
  readAgentSetup,
  readClaudeConfig,
  ICON_FILES,
  MAX_TITLE,
  recapSince,
  runDoctor,
  samePath,
  search,
  taskBoard,
  taskCreators,
  taskSteps,
  taskWorkers,
  tokenSavings,
  untrackedPhaseFiles,
  BOARD_MAX,
  BOARD_PAGE,
  type AgentActivity,
  type ApprovalDetail,
  type LinkView,
  type ProjectIcon,
  type ProjectContext,
  type ProjectSummary,
  type TaskStep,
  type TaskWorker,
  type TokenSavings,
} from '@projectbrain/core';
import {
  APPROVAL_TARGETS,
  escapeInvisible,
  foldBlank,
  parseRef,
  TASK_STATUSES,
  type ApprovalStatus,
  type ApprovalTarget,
  type ApprovalView,
  type DoctorResult,
  type ImportView,
  type PhaseView,
  type SearchHit,
  type TaskStatus,
  type TaskView,
} from '@projectbrain/shared';
import { brainModel, brainView, LOBES, recordsPerPoint, type Lobe, type LobeCounts } from './brain.js';
import { blocks, compact, gauge, heatmap, splitBar, type Part } from './charts.js';
import { refHref, tell } from './events.js';
import { escapeHtml, Html, html, join, notes } from './html.js';
import { M, statusLabel } from './i18n.js';
import { icon, type IconName } from './icons.js';
import { emptyList, filterPanel, isFiltered, listBar, pager, pageRequest, readList, selectField, statusOptions, type FilterField, type ListState, type QuickFilter } from './lists.js';
import { answerToken, askCard, messages, personName, questionText } from './records.js';
import {
  actionLabel,
  agentAvatar,
  agentName,
  ago,
  alertDialog,
  avatar,
  base,
  cmd,
  lobeCounts,
  num,
  page,
  pill,
  projectPage,
  settingsHref,
  standalone,
  statusIcon,
  taskHref,
  time,
  tokenBars,
  view,
  when,
  type ApprovalPanel,
  type ProjectLink,
  type ShownRequests,
} from './shell.js';

export { ago, layout, settingsHref, standalone, useView, when, type ApprovalPanel, type ProjectLink, type ShownRequests } from './shell.js';
export * from './records.js';
export { savingsPage } from './savings.js';
export { healthPage } from './health.js';
export { parseSection, settingsPage, type ProjectStorage, type SystemInfo } from './settings.js';

// ---------------------------------------------------------------------------
// Connect wizard
// ---------------------------------------------------------------------------

/**
 * The connect wizard's state, read from the overview's query: `?connect=<step>&sel=1&claude=1…`.
 * Every step is a plain page, so the wizard needs no script; the person runs every command.
 */
export interface ConnectChoice {
  step: number;
  claude: boolean;
  codex: boolean;
  hook: boolean;
  docs: boolean;
  /** Step 1 was sent without an agent. */
  missing: boolean;
}

/** What the wizard reads on this machine: Claude Code's settings file. */
export interface ConnectEnv {
  claudeConfig: string;
}

export const CONNECT_STEPS = 4;
const CHOICE_KEYS = ['claude', 'codex', 'hook', 'docs'] as const;

export function parseConnect(q: URLSearchParams): ConnectChoice | null {
  const raw = q.get('connect');
  if (raw === null) return null;
  const n = Number(raw);
  let step = Number.isInteger(n) && n >= 1 && n <= CONNECT_STEPS ? n : 1;
  const on = (k: string) => q.get(k) === '1';
  // A fresh wizard starts with Claude Code and the hook; after that the person's choice counts.
  const picked = q.get('sel') === '1';
  const claude = picked ? on('claude') : true;
  const codex = on('codex');
  const hook = claude && (picked ? on('hook') : true);
  const docs = on('docs');
  const missing = step > 1 && !claude && !codex;
  if (missing) step = 1;
  return { step, claude, codex, hook, docs, missing };
}

function connectHref(p: ProjectLink, c: ConnectChoice, step: number): string {
  const q = new URLSearchParams({ connect: String(step), sel: '1' });
  for (const k of CHOICE_KEYS) if (c[k]) q.set(k, '1');
  return `${base(p)}?${q.toString()}`;
}

function installArgs(c: ConnectChoice): string {
  return ['agents install', c.claude ? '--claude' : '', c.codex ? '--codex' : '', c.hook ? '--hook' : '', c.docs ? '' : '--no-instructions'].filter(Boolean).join(' ');
}

const stateRow = (ok: boolean, label: string, word: string) =>
  html`<li class="${ok ? 'ok' : 'todo'}"><span class="state-mark" aria-hidden="true">${ok ? icon('check') : ''}</span><span>${label}</span><span class="state-word">${word}</span></li>`;

/** Claude Code's registration for this folder, read from its settings file, as rows and fix commands. */
function claudeRegistration(ctx: ProjectContext, p: ProjectLink, env: ConnectEnv): { ready: boolean; body: Html } {
  const m = M().connect;
  const read = readClaudeConfig(env.claudeConfig);
  if (!read.ok) return { ready: false, body: html`<p class="wizard-warn">${read.reason === 'missing' ? m.noConfig(env.claudeConfig) : m.badConfig(env.claudeConfig)}</p>` };
  const r = checkClaudeRegistration(read.json, ctx.root);
  const rows: Html[] = [];
  let missing = false;
  for (const e of r.entries) {
    const ok = e.registered && (e.serverRoot === null || samePath(e.serverRoot, ctx.root));
    const label = !e.registered ? m.pathMissing(e.path) : ok ? m.pathOk(e.path) : m.pathOther(e.path, e.serverRoot ?? '');
    rows.push(stateRow(ok, label, ok ? m.found : m.notYet));
    if (!ok) missing = true;
  }
  if (r.entries.length === 0 && !r.userScope) {
    rows.push(stateRow(false, m.noEntries, m.notYet));
    missing = true;
  }
  const ready = r.userScope || (r.entries.length > 0 && !missing);
  return {
    ready,
    body: html`<ul class="state">${rows}</ul>${r.userScope ? html`<p class="wizard-warn">${m.userScope}</p>` : ''}${
      missing ? html`<p>${m.registerRun}</p><pre>${cmd(p, 'agents doctor')}</pre>` : ''
    }`,
  };
}

/** The wizard as a dialog over the overview: a step list, the step, then Back and Next. */
export function connectWizard(ctx: ProjectContext, p: ProjectLink, c: ConnectChoice, env: ConnectEnv): Html {
  const m = M().connect;
  const close = base(p);
  const nav = (back: Html | '', next: Html) => html`<div class="alert-actions">${back}<span class="grow"></span>${next}</div>`;
  const backTo = (step: number) => html`<a class="button" href="${connectHref(p, c, step)}">${m.back}</a>`;
  const nextTo = (step: number) => html`<a class="button primary" href="${connectHref(p, c, step)}">${m.next}</a>`;
  const recheck = (step: number) => html`<a class="button" href="${connectHref(p, c, step)}">${icon('refresh-cw')}<span>${m.recheck}</span></a>`;
  let title: string;
  let body: Html;

  if (c.step === 1) {
    title = m.chooseTitle;
    const box = (k: (typeof CHOICE_KEYS)[number], label: string, hint: string, sub = false) =>
      html`<label class="choice${sub ? ' sub' : ''}"><input type="checkbox" name="${k}" value="1"${c[k] ? html` checked` : ''}><span><strong>${label}</strong><span class="hint">${hint}</span></span></label>`;
    body = html`<form method="get" action="${close}"><input type="hidden" name="connect" value="2"><input type="hidden" name="sel" value="1">
<p>${m.chooseText}</p>${c.missing ? html`<p class="wizard-warn" role="alert">${m.pickOne}</p>` : ''}
<div class="choices">${box('claude', m.claude, m.claudeHint)}${box('hook', m.hook, m.hookHint, true)}${box('codex', m.codex, m.codexHint)}${box('docs', m.docs, m.docsHint)}</div>
${nav(html`<a class="button" href="${close}">${M().server.cancel}</a>`, html`<button class="primary">${m.next}</button>`)}</form>`;
  } else if (c.step === 2) {
    title = m.installTitle;
    const setup = readAgentSetup(ctx.root);
    const rows = [...(c.hook ? [stateRow(setup.hook, m.hookFile, setup.hook ? m.found : m.notYet)] : []), ...(c.codex ? [stateRow(setup.codex, m.codexFile, setup.codex ? m.found : m.notYet)] : [])];
    body = html`<p>${m.installText}</p><pre>${cmd(p, installArgs(c))}</pre>
${rows.length ? html`<ul class="state">${rows}</ul>` : ''}
${nav(backTo(1), html`${rows.length ? recheck(2) : ''}${nextTo(3)}`)}`;
  } else if (c.step === 3) {
    title = m.registerTitle;
    const claude = c.claude ? claudeRegistration(ctx, p, env) : null;
    const codex = c.codex ? readAgentSetup(ctx.root).codex : null;
    body = html`${claude ? html`<h4>${m.claude}</h4><p>${m.registerClaude}</p>${claude.body}` : ''}
${codex !== null ? html`<h4>${m.codex}</h4><ul class="state">${stateRow(codex, m.codexFile, codex ? m.found : m.notYet)}</ul><p>${m.registerCodex}</p>` : ''}
<p class="hint">${m.newSession}</p>
${nav(backTo(2), html`${recheck(3)}${nextTo(4)}`)}`;
  } else {
    title = m.tryTitle;
    // Connected means a session or a context, as in the getting-started list; other activity is not proof.
    const agents = agentActivity(ctx).filter((a) => a.sessions > 0 || a.contexts > 0);
    const connected = agents.length > 0;
    body = html`<p>${m.tryText}</p><pre>${m.tryPrompt}</pre>
${connected
    ? html`<p class="wizard-ok" role="status">${icon('circle-check')}<span><strong>${m.tryDone(agents.map((a) => agentName(a.actor)).join(', '))}</strong> ${m.tryDoneText}</span></p>`
    : html`<p class="wizard-wait" role="status">${m.tryWaiting}</p><p class="hint">${m.stuck} <code>${cmd(p, 'agents doctor')}</code></p>`}
${nav(backTo(3), connected ? html`<a class="button primary" href="${close}">${m.finish}</a>` : html`${recheck(4)}<a class="button" href="${close}">${m.close}</a>`)}`;
  }

  const steps = m.steps.map((label, i) => {
    const n = i + 1;
    const state = n < c.step ? 'done' : n === c.step ? 'current' : 'todo';
    return html`<li class="${state}"${n === c.step ? html` aria-current="step"` : ''}><span class="n" aria-hidden="true">${n < c.step ? icon('check') : String(n)}</span><span>${label}</span></li>`;
  });
  return html`<div class="scrim" aria-hidden="true"></div><dialog class="alert wizard" open role="dialog" aria-modal="true" aria-labelledby="wizard-title">
<div class="wizard-head"><h2 id="wizard-title">${m.title}</h2><a class="wizard-close" href="${close}" aria-label="${m.close}" title="${m.close}">${icon('x')}</a></div>
<ol class="wsteps">${steps}</ol>
<h3>${title}</h3>${body}</dialog>`;
}

// ---------------------------------------------------------------------------
// Overview, approvals, phases, tasks
// ---------------------------------------------------------------------------

export type ListedProject = ProjectLink & { summary: ProjectSummary | null; savings?: TokenSavings | null; lobes?: LobeCounts; lastAgent?: AgentActivity | null; error?: string };

/** All projects, listed like chats: who was active last, what waits for you. */
export function homePage(projects: ListedProject[]): Html {
  const m = M();
  if (projects.length === 0) return standalone(m.common.projects, html`<div class="card">${m.home.noneRegistered}</div>`);
  const rows = projects.map((p) => {
    const s = p.summary;
    const problem = !p.available ? m.home.missing : s === null ? m.home.cannotOpen(p.error ?? 'unknown error') : s.journal.ok ? '' : m.home.journalBroken;
    const waiting = s ? s.approvals.pending + s.questions.blocking : 0;
    // The saving is an estimate and says so; a project without one shows nothing here.
    const pct = p.savings && p.savings.savedTokens > 0 ? p.savings.savedPercent : null;
    const preview = p.lastAgent ? m.home.agentActive(agentName(p.lastAgent.actor), ago(p.lastAgent.lastActiveAt)) : s ? m.home.noAgentYet : '';
    const facts: Html[] = [];
    if (s) facts.push(html`<span><strong>${String(s.tasks.in_progress)}</strong> ${m.home.inProgress}</span>`);
    if (pct !== null) facts.push(html`<span><strong>${m.common.pct(pct)}</strong> ${m.home.tokensSaved}</span>`);
    return html`<li><a class="chat" href="${base(p)}"><span class="chat-brain">${p.lobes ? brainView(p.lobes) : ''}</span>${avatar(p, 'lg')}<span class="chat-body">
<span class="chat-top"><strong class="chat-name">${p.name}</strong>${p.lastAgent ? html`<span class="time">${time(p.lastAgent.lastActiveAt)}</span>` : ''}</span>
<span class="chat-bottom"><span class="preview">${preview}</span>${waiting > 0 ? html`<span class="badge" title="${m.common.waitingForYou}">${waiting}</span>` : ''}</span>
<span class="chat-meta"><span class="path">${p.root}</span>${facts.length ? join(facts, ' ') : ''}${problem ? pill('error', problem) : ''}</span>
</span></a></li>`;
  });
  return standalone(m.common.projects, html`<ul class="chats">${rows}</ul>`, m.home.sub);
}
/** For each agent working now, the task it is on (the first one, newest step first). */
function nowOn(p: ProjectLink, tasks: TaskView[], workers: Map<string, TaskWorker>): Map<string, Html> {
  const out = new Map<string, Html>();
  for (const t of tasks) {
    const w = workers.get(t.ref);
    if (!w?.active || out.has(w.actor)) continue;
    out.set(w.actor, html`<a class="person-now" href="${taskHref(p, t.ref)}"><span class="pulse" aria-hidden="true"></span><span class="ref">${t.ref}</span><span class="now-title">${t.title}</span></a>`);
  }
  return out;
}

/** Agents as a contact list: avatar, name, last seen, what they did last. */
function agentsBox(p: ProjectLink, agents: AgentActivity[], now: Map<string, Html> = new Map()): Html {
  const m = M();
  if (agents.length === 0) {
    return html`<h2>${m.agents.title}</h2><div class="card attn"><p><strong>${m.agents.noneTitle}</strong> ${m.agents.noneText}</p>
<p class="card-action"><a class="button primary" href="${base(p)}?connect=1">${icon('link')}<span>${m.connect.open}</span></a></p></div>`;
  }
  return html`<h2>${m.agents.title}</h2><div class="card flush"><ul class="people">${agents.map(
    (a) => html`<li title="${`${m.people.lastSeen(ago(a.lastActiveAt))}, ${m.people.stats(num(a.sessions), num(a.contexts))}${a.savedTokens > 0 ? `, ${m.people.saved(num(a.savedTokens))}` : ''}`}">${agentAvatar(a.actor)}<div class="person"><div class="person-top"><strong>${agentName(a.actor)}</strong><span class="seen">${ago(a.lastActiveAt)}</span></div>
${now.get(a.actor) ?? html`<div class="person-sub">${actionLabel(a.lastAction)}</div>`}</div></li>`,
  )}</ul><p class="card-foot"><a href="${base(p)}?connect=1">${icon('link')}<span>${m.connect.another}</span></a></p></div>`;
}

/** Approval requests whose target is a mandatory rule: approving them asks once more. */
export function mandatoryRefs(ctx: ProjectContext, pending: ApprovalView[]): Set<string> {
  const refs = new Set<string>();
  for (const a of pending) {
    if (a.targetType !== 'rule' || a.action !== 'activate') continue;
    const t = getApproval(ctx, parseRef(a.ref, 'approval').id).target;
    if ('severity' in t && t.severity === 'mandatory') refs.add(a.ref);
  }
  return refs;
}

/**
 * What a request asks, in the interface language. The stored summary begins with words in the
 * record language ("Decision D-2: ..."); that part is told again from the request's own fields.
 */
export function requestTitle(a: ApprovalView): Html {
  const known = /^[^\n:]{0,60}?\b([A-Z]-\d+)\b[^\n:]{0,40}: ([\s\S]+)$/.exec(a.summary);
  if (known === null || known[1] !== a.target) return html`${a.summary}`;
  const kind = a.targetType === 'decision' && a.action === 'supersede' ? 'supersede' : a.targetType;
  return html`<span class="req-kind">${M().approvals.kinds[kind] ?? kind} ${a.target}:</span> ${known[2]!}`;
}

function approvalTop(a: ApprovalView, mandatory: boolean): Html {
  return html`<div class="item-top"><span class="${a.status === 'pending' ? 'turn' : 'ref'}">${a.ref}</span><span class="item-title">${requestTitle(a)}</span>${mandatory ? pill('mandatory', M().server.mandatory) : ''}</div><div class="item-sub">${agentName(a.requestedBy)} · ${time(a.createdAt)}</div>`;
}

/** One row per request, like a message in an inbox. */
function approvalItem(a: ApprovalView, mandatory: boolean, more: Html | '' = ''): Html {
  return html`<li><div class="item">${agentAvatar(a.requestedBy, 'sm')}<div class="item-body">${approvalTop(a, mandatory)}</div></div>${more}</li>`;
}

/**
 * The same row with a checkbox and one-click buttons, inside the decision form. A request that is
 * `cut` short here gets no way to approve it, only a link to the page that shows all of it.
 */
function approvalPick(p: ProjectLink, a: ApprovalView, mandatory: boolean, cut: boolean, more: Html | '' = ''): Html {
  const m = M().server;
  if (cut) {
    return html`<li><div class="item pick"><span class="pick-body">${agentAvatar(a.requestedBy, 'sm')}<span class="item-body">${approvalTop(a, mandatory)}</span></span>
<span class="row-actions"><a class="button" href="${page(p, `approvals/${a.ref}`)}">${m.readAll}</a><button class="no" name="reject" value="${a.ref}">${m.reject}</button></span></div>${more}</li>`;
  }
  const id = `pick-${a.ref}`;
  return html`<li><div class="item pick"><input type="checkbox" name="ref" value="${a.ref}" id="${id}" aria-label="${m.select(a.ref)}">
<label for="${id}" class="pick-body">${agentAvatar(a.requestedBy, 'sm')}<span class="item-body">${approvalTop(a, mandatory)}</span></label>
<span class="row-actions"><button class="yes" name="approve" value="${a.ref}">${m.approve}</button><button class="no" name="reject" value="${a.ref}">${m.reject}</button></span></div>${more}</li>`;
}

// -- phases ------------------------------------------------------------------

const PHASE_ICON: Record<PhaseView['status'], IconName> = { empty: 'circle', planned: 'circle-dashed', active: 'loader', waiting: 'clock', on_hold: 'ban', to_verify: 'eye', done: 'circle-check' };
/** The status colour each phase state borrows. */
const PHASE_TONE: Record<PhaseView['status'], TaskStatus> = { empty: 'backlog', planned: 'backlog', active: 'in_progress', waiting: 'in_progress', on_hold: 'backlog', to_verify: 'in_review', done: 'done' };
/** Open phases list what needs a person first. */
const PHASE_ORDER: Record<PhaseView['status'], number> = { waiting: 0, active: 1, to_verify: 2, on_hold: 3, planned: 4, empty: 5, done: 6 };
const phaseLabel = (status: string) => M().phases.state[status] ?? status;
const phaseState = (status: PhaseView['status']) => html`<span class="col-icon ${PHASE_TONE[status]}" aria-hidden="true">${icon(PHASE_ICON[status])}</span>`;
const phasePill = (status: PhaseView['status']) => pill(PHASE_TONE[status], phaseLabel(status));
const phaseHref = (p: ProjectLink, ref: string) => `${base(p)}/phases/${ref}`;
const phaseTotal = (ph: PhaseView) => Object.values(ph.tasks).reduce((a, b) => a + b, 0);

/** The tasks of a phase by status, finished ones first: how far it is, without a made-up percentage. */
const BAR_ORDER: TaskStatus[] = ['done', 'in_review', 'in_progress', 'blocked', 'ready', 'backlog'];
const taskParts = (ph: PhaseView): Part[] => BAR_ORDER.map((st) => ({ label: M().column[st] ?? st, value: ph.tasks[st], tone: st }));

function phaseRow(p: ProjectLink, ph: PhaseView): Html {
  const m = M().phases;
  const total = phaseTotal(ph);
  return html`<li><a class="phase-row ${PHASE_TONE[ph.status]}" href="${phaseHref(p, ph.ref)}">${phaseState(ph.status)}<span class="phase-key">${ph.key ?? ph.ref}</span>
<span class="phase-main"><span class="phase-name">${ph.name}</span>${ph.stateNote && ph.status !== 'done' ? html`<span class="phase-note">${ph.stateNote}</span>` : ''}</span>
<span class="phase-side">${ph.sourceChanged ? html`<span class="pill stale" title="${m.sourceChangedHint}">${m.sourceChanged}</span>` : ''}${phasePill(ph.status)}${total
    ? html`<span class="phase-progress">${splitBar(taskParts(ph), true)}<span class="small muted" title="${m.tasksDone(ph.tasks.done, total)}">${ph.tasks.done}/${total}</span></span>`
    : html`<span class="small muted">${m.noTasks}</span>`}</span></a></li>`;
}

/** Phase files next to the imported ones that no import or phase report brought in yet. */
function untrackedNotice(ctx: ProjectContext, p: ProjectLink, compact: boolean): Html | '' {
  const files = untrackedPhaseFiles(ctx);
  if (!files.length) return '';
  const m = M().phases;
  if (compact) return html`<p class="untracked small"><a href="${page(p, 'phases')}#untracked">${m.untrackedTitle(files.length)}</a></p>`;
  const cap = 12;
  return html`<div class="card attn untracked" id="untracked"><h3>${m.untrackedTitle(files.length)}</h3>
<ul class="plain small">${files.slice(0, cap).map((f) => html`<li><span class="ref">${f.key}</span> <code>${f.path}</code></li>`)}</ul>${files.length > cap ? html`<p class="small muted">${m.untrackedMore(files.length - cap)}</p>` : ''}
<p class="hint">${m.untrackedHint}</p></div>`;
}

export function phasesPage(ctx: ProjectContext, p: ProjectLink, params: URLSearchParams = new URLSearchParams()): Html {
  const mm = M();
  const m = mm.phases;
  // A phase's state follows from its tasks, so phases are read together; a plan has tens of them,
  // and their tasks are only counted.
  const list = listPhases(ctx);
  if (!list.length) {
    return projectPage(ctx, p, 'phases', mm.sub.phases, html`<p class="empty">${m.none}</p><div class="card"><h3>${m.howTitle}</h3><p>${m.how}</p></div>`, { sub: mm.about.phases });
  }
  const path = page(p, 'phases');
  const open = list.filter((ph) => ph.status !== 'done').sort((a, b) => PHASE_ORDER[a.status] - PHASE_ORDER[b.status] || a.position - b.position);
  const done = list.filter((ph) => ph.status === 'done');
  const states = [...new Set(open.map((ph) => ph.status))];
  const quick: QuickFilter = { name: 'show', label: mm.detail.status, options: [['open', m.openTab, open.length], ['done', m.doneTab, done.length], ['all', mm.list.all, list.length]] };
  const fields: FilterField[] = [
    { name: 'state', label: mm.detail.status, kind: 'select', options: states.map((x) => [x, phaseLabel(x)]) },
    { name: 'tasks', label: mm.tabs.tasks, kind: 'select', options: [['some', m.withTasks], ['none', m.withoutTasks]] },
  ];
  const s = readList(params, fields, quick);
  const show = s.values['show'];
  const needle = s.text.toLocaleLowerCase(mm.lang);
  const has = (ph: PhaseView) => [ph.key, ph.ref, ph.name, ph.stateNote, ph.description].some((x) => (x ?? '').toLocaleLowerCase(mm.lang).includes(needle));
  const matching = (show === 'open' ? open : show === 'done' ? done : [...open, ...done]).filter(
    (ph) => (!needle || has(ph)) && (!s.values['state'] || ph.status === s.values['state']) && (!s.values['tasks'] || (phaseTotal(ph) > 0) === (s.values['tasks'] === 'some')),
  );
  const pages = Math.max(1, Math.ceil(matching.length / s.size));
  const at = Math.min(s.page, pages);
  const items = matching.slice((at - 1) * s.size, at * s.size);
  const byState = Object.keys(PHASE_ORDER) as Array<PhaseView['status']>;
  const overall = splitBar(byState.map((x) => ({ label: phaseLabel(x), value: list.filter((ph) => ph.status === x).length, tone: `p-${x}` })));
  const filtered = isFiltered(s, fields);
  return projectPage(
    ctx,
    p,
    'phases',
    mm.sub.phases,
    html`${untrackedNotice(ctx, p, false)}<section class="card plan-bar"><h3>${m.overviewSummary(done.length, list.length)}</h3>${overall}</section>
${listBar(path, s, m.search, fields, quick)}
${items.length ? html`<ul class="phase-list card flush">${items.map((ph) => phaseRow(p, ph))}</ul>` : emptyList(path, filtered, show === 'open' ? m.allDone : m.none)}
${pager(path, s, { items, total: matching.length, all: list.length, counts: {}, page: at, pages, limit: s.size }, quick)}`,
    { sub: mm.about.phases },
  );
}

export function phasePage(ctx: ProjectContext, p: ProjectLink, id: number): Html {
  const mm = M();
  const m = mm.phases;
  const d = mm.detail;
  const ph = getPhase(ctx, id);
  const { tasks, total } = phaseTasks(ctx, id);
  const items = ph.key === null ? { decisions: [], questions: [] } : phaseItems(ctx, ph.key);
  const decisions = items.decisions.flatMap((n) => {
    try {
      return [getDecision(ctx, n)];
    } catch {
      return [];
    }
  });
  const questions = items.questions.flatMap((n) => {
    try {
      return [getQuestion(ctx, n)];
    } catch {
      return [];
    }
  });
  const taskLine = (t: TaskView) => html`<li><a href="${taskHref(p, t.ref)}">${statusIcon(t.status)}<span class="ref">${t.ref}</span> <span>${t.title}</span></a></li>`;
  const prop = (label: string, value: Html | string) => html`<dt>${label}</dt><dd>${value}</dd>`;
  const main = html`
${ph.stateNote && ph.status !== 'done' ? html`<div class="card attn"><strong>${m.waitsFor}:</strong> ${ph.stateNote}</div>` : ''}
${ph.sourceChanged ? html`<div class="card attn small">${m.sourceChangedHint}</div>` : ''}
${ph.description ? html`<h2>${m.notes}</h2><div class="card">${notes(ph.description)}</div>` : ''}
<h2>${m.tasks}</h2>
${total
    ? html`<div class="card">${splitBar(taskParts(ph))}<ul class="phase-tasks">${tasks.map(taskLine)}</ul>${total > tasks.length ? html`<p><a href="${page(p, 'tasks')}?phase=${ph.ref}">${M().overview.more(total - tasks.length)}</a></p>` : ''}</div>`
    : html`<p class="empty">${m.noTasks}</p>`}
${decisions.length ? html`<h2>${m.decisions}</h2><div class="stack">${decisions.map(
      (x) => html`<article class="card entry" id="${x.ref}"><header class="entry-head"><a class="ref" href="${page(p, 'decisions')}/${x.ref}">${x.ref}</a><h3>${x.title}</h3>${pill(x.status)}</header><p>${x.decision}</p>${x.context ? html`<p class="small muted">${x.context}</p>` : ''}</article>`,
    )}</div>` : ''}
${questions.length ? html`<h2>${m.questions}</h2><div class="stack">${questions.map(
      (q) => html`<article class="card entry ${q.status === 'open' && q.blocking ? 'attn' : ''}" id="${q.ref}"><header class="entry-head"><a class="ref" href="${page(p, 'questions')}/${q.ref}">${q.ref}</a><h3>${questionText(q.text, ph.key)}</h3>${pill(q.status)}</header>
${q.answer ? html`<p><strong>${mm.questions.answer}</strong> ${q.answer}</p>` : html`<p class="hint">${mm.questions.answerCmd} <code>${cmd(p, `questions answer ${q.ref} "${mm.overview.yourAnswer}"`)}</code></p>`}</article>`,
    )}</div>` : ''}`;
  const side = html`<aside class="card details"><h2>${d.title}</h2><dl class="props">
${prop(d.status, phasePill(ph.status))}
${ph.key ? prop(m.key, ph.key) : ''}
${prop(m.tasks, total ? m.tasksDone(ph.tasks.done, total) : m.noTasks)}
${ph.source ? prop(m.source, html`<code>${ph.source}</code>${ph.sourceChanged ? html`<br>${pill('stale', m.sourceChanged)}` : ''}`) : ''}
${prop(d.createdBy, personName(ph.createdBy))}
${prop(d.created, when(ph.createdAt))}
${prop(d.updated, when(ph.updatedAt))}
</dl></aside>`;
  return projectPage(ctx, p, 'phases', ph.name, html`<div class="issue"><div class="issue-main">${main}</div>${side}</div>`, {
    trail: [[mm.sub.phases, page(p, 'phases')], [ph.key ?? ph.ref, null]],
  });
}

/** How much of a package a list row shows; the request's own page shows all of it. */
const PREVIEW = { phases: 80, tasks: 40, decisions: 40, questions: 40 };

/** Whether a list row leaves out part of a package; then it cannot be approved from the list. */
const isCut = (t: ApprovalDetail['target']): boolean =>
  'counts' in t &&
  (t.phases.length > PREVIEW.phases || t.phases.some((ph) => ph.items.length > PREVIEW.tasks) || t.decisions.length > PREVIEW.decisions || t.questions.length > PREVIEW.questions);

/**
 * Text an agent wrote, where a person decides about it: long empty stretches as their number, and
 * text with line breaks set apart, so that its further lines do not look like the page's own.
 * Characters nobody sees are shown as escapes, as on the terminal.
 */
function said(value: string): Html {
  const m = M().approvals;
  const lines = foldBlank(escapeInvisible(value), { lines: m.blankLines, spaces: m.blankSpaces });
  return lines.length > 1 ? html`<span class="said">${lines.join('\n')}</span>` : html`${lines.join('')}`;
}

/**
 * What an import package holds, under its approval row: every text that would be written, and what
 * it replaces. In a list long packages are cut, with a link to the request's own page, and folded
 * unless the person can decide them there (`deciding`). On its own page (`full`) nothing is left
 * out, because a person approves all of it.
 */
function importPreview(p: ProjectLink, ref: string, v: ImportView, full: boolean, deciding: boolean): Html {
  const m = M().imports;
  const max = full ? { phases: Infinity, tasks: Infinity, decisions: Infinity, questions: Infinity } : PREVIEW;
  const rest = (total: number, limit: number) => (total > limit ? html`<p class="small muted">${m.andMore(total - limit)} <a href="${page(p, `approvals/${ref}`)}">${m.openAll}</a></p>` : '');
  const text = (label: string, value: string | null) => (value === null ? '' : html`<div class="full-text"><strong>${label}</strong> ${said(value)}</div>`);
  const tasksOf = (items: ImportView['phases'][number]['items']) => html`<ul class="plain small">${items.slice(0, max.tasks).map(
    (t) => html`<li>${t.task ? html`<span class="ref">${t.task}</span> ` : v.status === 'proposed' ? html`<span class="muted">${m.isNew}</span> ` : ''}${said(t.title)} ${t.from !== null && t.from !== t.to ? html`${pill(t.from)} → ` : ''}${pill(t.to)}${t.from !== null && t.from === t.to ? html` <span class="muted">${m.unchanged}</span>` : ''}${t.now ? html` <span class="muted">${m.now} ${pill(t.now)}</span>` : ''}${t.to === 'in_review' && t.from !== 'in_review' ? html` <span class="muted">${m.needsReview}</span>` : ''}${t.unmet.length ? html`<div class="muted">${said(m.notDone(t.unmet.join('; ')))}</div>` : ''}${t.criteria.length ? html`<div class="muted">${m.criteria}</div>${t.criteria.map((x) => html`<div class="full-text"><strong>${x.met ? '✓' : '✗'}</strong> ${said(x.text)}</div>${x.evidence.map((e) => html`<div class="full-text muted">${said(e)}</div>`)}`)}` : ''}${text(m.description, t.description)}</li>`,
  )}</ul>${rest(items.length, max.tasks)}`;
  const known = v.existing.phases + v.existing.tasks + v.existing.decisions + v.existing.questions;
  const states = v.phases.slice(0, max.phases).map(
    (ph) => html`<li>${phaseState(ph.state === 'in_progress' ? 'active' : ph.state)}<span class="phase-key">${ph.key}</span><span class="phase-main"><span class="phase-name">${said(ph.name)}</span>${ph.stateNote ? html`<span class="phase-note">${said(ph.stateNote)}</span>` : ''}</span><span class="phase-side">${ph.existing ? html`<span class="pill note">${m.update}</span>` : ''}${phasePill(ph.state === 'in_progress' ? 'active' : ph.state)}${ph.tasks ? html`<span class="small muted">${ph.done}/${ph.tasks}</span>` : ''}</span>
<div class="phase-full">${ph.previous && ph.previous.name !== ph.name ? text(m.nameNow, ph.previous.name) : ''}${ph.previous?.state && ph.previous.state !== ph.state ? html`<div class="full-text"><strong>${m.stateNow}</strong> ${phasePill(ph.previous.state === 'in_progress' ? 'active' : ph.previous.state)}</div>` : ''}${ph.previous && ph.previous.stateNote !== ph.stateNote ? text(ph.stateNote ? m.noteNow : m.noteRemoved, ph.previous.stateNote) : ''}
${text(m.description, ph.description)}${ph.previous && ph.previous.description !== ph.description ? text(ph.description ? m.descriptionNow : m.descriptionRemoved, ph.previous.description) : ''}${text(m.file, ph.source)}${ph.items.length ? tasksOf(ph.items) : ''}</div></li>`,
  );
  return html`${full || (deciding && !view.folded) ? html`<details class="import-preview" open>` : html`<details class="import-preview">`}<summary>${m.show}: ${m.contents(v.counts.phases, v.counts.tasks, v.counts.decisions, v.counts.questions)}</summary>
<p class="small muted">${m.files(v.sources.length)} ${known ? m.existing(known) : ''} ${m.effect}</p>
${v.phases.length ? html`<h4>${m.phases}</h4><ul class="phase-list compact">${states}</ul>${rest(v.phases.length, max.phases)}` : ''}
${v.decisions.length ? html`<h4>${m.decisions}</h4><ul class="plain small">${v.decisions.slice(0, max.decisions).map((x) => html`<li>${x.phase ? html`<span class="ref">${x.phase}</span> ` : ''}<strong>${said(x.title)}</strong>${x.existing ? html` <span class="muted">${m.unchanged}</span>` : ''}<div class="full-text">${said(x.decision)}</div>${text(m.context, x.context)}${text(m.file, x.source)}</li>`)}</ul>${rest(v.decisions.length, max.decisions)}` : ''}
${v.questions.length ? html`<h4>${m.questions}</h4><ul class="plain small">${v.questions.slice(0, max.questions).map((x) => html`<li>${x.phase ? html`<span class="ref">${x.phase}</span> ` : ''}${said(x.text)}${x.answered ? html` ${pill('answered', m.answered)}` : ''}${x.blocking ? html` ${pill('warn', m.blocking)}` : ''}${text(m.answer, x.answer)}${text(m.file, x.source)}</li>`)}</ul>${rest(v.questions.length, max.questions)}` : ''}
${full && v.sources.length ? html`<h4>${m.fileList}</h4><ul class="plain small">${v.sources.map((s) => html`<li><code>${s}</code></li>`)}</ul>` : ''}
</details>`;
}

/**
 * The full text behind a request, under its row. The row's own line is a shortened summary, so
 * without this a person could approve words they never saw.
 */
function approvalBody(p: ProjectLink, { approval: a, target: t, replaces, replacesMemory }: ApprovalDetail, full: boolean, deciding = false): Html {
  const m = M().approvals;
  if ('counts' in t) return importPreview(p, a.ref, t, full, deciding);
  const text = (label: string, value: string | null) => (value === null || value === '' ? '' : html`<div class="full-text field"><strong>${label}</strong> ${said(value)}</div>`);
  let body: Html;
  if ('gate' in t) {
    const evidence = new Map(t.evidence.filter((e) => e.current).map((e) => [e.ref, e]));
    const told = new Set<string>();
    // In full the first time; evidence that covers several criteria is only named after that.
    const tell = (ref: string): Html | '' => {
      const e = evidence.get(ref);
      if (e === undefined) return '';
      const again = told.has(ref);
      told.add(ref);
      return html`<div class="full-text muted">${ref} [${e.kind}]: ${said(e.summary)}</div>${!again && e.details ? html`<div class="full-text evidence-details">${said(e.details)}</div>` : ''}`;
    };
    const criteria = t.gate.criteria.map((c) => html`<div class="full-text field mark"><strong>${c.evidence.length ? '✓' : '✗'}</strong> ${said(c.text)}</div>${c.evidence.map(tell)}`);
    // Evidence no criterion names, such as all of it on a task without criteria.
    const rest = [...evidence.keys()].filter((ref) => !told.has(ref));
    body = html`${text(m.title, t.task.title)}${text(m.description, t.task.description)}${criteria}${rest.length ? html`<div class="full-text"><strong>${m.evidence}</strong></div>${rest.map(tell)}` : ''}${t.task.status === 'done' || t.gate.passed ? '' : text(m.unmet, t.gate.unmet.join('; '))}<p><a href="${taskHref(p, t.task.ref)}">${m.openTask(t.task.ref)}</a></p>`;
  } else if ('title' in t) {
    body = html`${text(m.title, t.title)}${text(m.decision, t.decision)}${text(m.context, t.context)}${text(m.consequences, t.consequences)}${replaces ? text(m.replaces(replaces.ref), `${replaces.title}: ${replaces.decision}`) : ''}`;
  } else if ('severity' in t) body = html`${text(m.rule, t.text)}${text(m.severity, statusLabel(t.severity))}${text(m.scope, t.scope)}`;
  else body = html`${text(m.memory, t.summary)}${text(m.kind, M().memory.kinds[t.kind] ?? t.kind)}${text(m.key, t.key)}${t.value === null ? '' : text(m.value, JSON.stringify(t.value))}${t.sources.map((s) => text(m.file, s.path))}${replacesMemory ? text(m.replacesMemory(replacesMemory.ref), replacesMemory.summary) : ''}`;
  return html`${full || !view.folded ? html`<details class="import-preview" open>` : html`<details class="import-preview">`}<summary>${m.fullText}</summary>${body}</details>`;
}

/** The phase summary on the overview: how far the plan is, and what the open phases wait for. */
function phasesBox(ctx: ProjectContext, p: ProjectLink): Html | '' {
  const list = listPhases(ctx);
  if (!list.length) return '';
  const m = M().phases;
  const done = list.filter((ph) => ph.status === 'done').length;
  const open = list.filter((ph) => ph.status !== 'done').sort((a, b) => PHASE_ORDER[a.status] - PHASE_ORDER[b.status] || a.position - b.position);
  const shown = open.slice(0, 6);
  return html`<section class="phases-box"><div class="section-head"><h2>${m.overviewTitle}</h2><span class="aside muted">${m.overviewSummary(done, list.length)}</span><a href="${page(p, 'phases')}">${m.overviewAll}</a></div>
${untrackedNotice(ctx, p, true)}
${shown.length ? html`<ul class="phase-list compact">${shown.map((ph) => phaseRow(p, ph))}</ul>${open.length > shown.length ? html`<a class="col-more" href="${page(p, 'phases')}">${M().overview.more(open.length - shown.length)}</a>` : ''}` : html`<p class="small muted">${m.allDone}</p>`}</section>`;
}

/**
 * Opens or folds the text under every waiting request at once. It is a choice of this browser,
 * kept like the language; each request can still be opened or folded on its own.
 */
function foldToggle(): Html {
  const m = M().approvals;
  return html`<a class="switch" role="switch" aria-checked="${view.folded ? 'false' : 'true'}" href="${settingsHref(view.path, { fold: view.folded ? '0' : '1' })}"><span class="knob" aria-hidden="true"></span><span>${m.showTexts}</span></a>`;
}

/** The terminal alternative, once for the whole list. */
function reviewHint(p: ProjectLink, pending: ApprovalView[], panel?: ApprovalPanel): Html | string {
  if (pending.length === 0) return '';
  const m = M().overview;
  const signIn = panel !== undefined && !panel.signedIn ? html`${M().server.signIn} ` : '';
  return html`<p class="hint">${signIn}${panel?.signedIn ? m.orInTerminal : m.inTerminal}: <code>${cmd(p, 'review')}</code> ${m.reviewRest}</p>`;
}

/**
 * What waits for a decision. Signed in: one form for the whole list, so a person can approve one
 * request, a selection or all of them at once. Otherwise a plain list with the terminal command,
 * or with a link to the page that has the form (`elsewhere`).
 */
function decisionCard(ctx: ProjectContext, p: ProjectLink, pending: ApprovalView[], panel: ApprovalPanel | undefined, full = false, elsewhere = false): Html {
  const mandatory = mandatoryRefs(ctx, pending);
  // Read once: the form token stands for exactly the text rendered from it.
  const details = new Map(pending.map((a) => [a.ref, getApproval(ctx, parseRef(a.ref, 'approval').id)]));
  const more = (a: ApprovalView): Html => approvalBody(p, details.get(a.ref)!, full, panel?.signedIn === true);
  if (pending.length === 0 || panel === undefined || !panel.signedIn) {
    return html`<div class="card flush waiting"><ul class="list">${pending.map((a) => approvalItem(a, mandatory.has(a.ref), more(a)))}</ul>${elsewhere ? html`<p class="hint"><a class="button primary" href="${page(p, 'approvals')}">${M().start.approveLink}</a></p>` : reviewHint(p, pending, panel)}</div>`;
  }
  const m = M().server;
  const shown: ShownRequests = new Map([...details].map(([ref, d]) => [ref, !full && isCut(d.target) ? null : approvalDigest(d)]));
  const approvable = [...shown.values()].filter((x) => x !== null).length;
  // While the texts are folded there is no "approve all": nobody approves a page of texts unseen.
  // The first submit button is what Enter in the reason field presses: rejecting the selection
  // needs a reason anyway, so a stray Enter can never approve anything.
  return html`<div class="card flush waiting"><form class="decide" method="post" action="${page(p, 'approvals')}">
<input type="hidden" name="challenge" value="${panel.challenge(p, shown)}">
<div class="decide-bar"><input class="reason" name="reason" maxlength="500" placeholder="${m.reason}" aria-label="${m.reason}"><button class="no" name="reject" value="selected">${m.rejectSelected}</button>
<span class="push"></span>${approvable > 0 ? html`<button class="yes" name="approve" value="selected">${m.approveSelected}</button>` : ''}${approvable > 1 && !view.folded ? html`<button class="yes" name="approve" value="all">${m.approveAll(approvable)}</button>` : ''}</div>
<ul class="list">${pending.map((a) => approvalPick(p, a, mandatory.has(a.ref), shown.get(a.ref) === null, more(a)))}</ul></form>
${reviewHint(p, pending, panel)}</div>`;
}

/** Hidden fields that carry a decision through a dialog: a fresh challenge and the requests. */
function carried(challenge: string, refs: string[]): Html {
  return html`<input type="hidden" name="challenge" value="${challenge}">${refs.map((r) => html`<input type="hidden" name="ref" value="${r}">`)}`;
}

/** Before mandatory rules become active: what they say, and one button. */
export function mandatoryDialog(p: ProjectLink, refs: string[], rules: Array<{ ref: string; target: string; text: string }>, challenge: string): Html {
  const m = M().server;
  const others = refs.filter((r) => !rules.some((x) => x.ref === r));
  return alertDialog(
    m.confirmTitle(rules.length),
    html`<p id="alert-text">${m.confirmText}</p>
<ul class="rules">${rules.map((r) => html`<li><span class="ref">${r.target}</span> ${r.text}</li>`)}</ul>
${others.length ? html`<p class="muted">${m.confirmAlso(others.join(', '))}</p>` : ''}
<form method="post" action="${page(p, 'approvals')}">${carried(challenge, refs)}
<div class="alert-actions"><a class="button" href="${page(p, 'approvals')}">${m.cancel}</a><button class="yes" name="approve" value="selected" autofocus>${m.confirmYes(refs.length)}</button></div></form>`,
    'warn',
  );
}

/** Rejecting always needs a reason: the dialog asks for it, for one request or a selection. */
export function rejectDialog(p: ProjectLink, items: Array<{ ref: string; summary: string }>, challenge: string): Html {
  const m = M().server;
  return alertDialog(
    m.rejectTitle(items.length === 1 ? items[0]!.ref : String(items.length)),
    html`<p id="alert-text">${m.rejectText}</p>
<ul class="rules">${items.map((a) => html`<li><span class="ref">${a.ref}</span> ${a.summary}</li>`)}</ul>
<form method="post" action="${page(p, 'approvals')}">${carried(challenge, items.map((a) => a.ref))}
<label class="field-label" for="alert-reason">${m.reason}</label><textarea id="alert-reason" name="reason" rows="3" maxlength="500" required autofocus></textarea>
<div class="alert-actions"><a class="button" href="${page(p, 'approvals')}">${m.cancel}</a><button class="no solid" name="reject" value="selected">${m.rejectButton(items.length)}</button></div></form>`,
    'danger',
  );
}

/** Which of the two dialogs about the project's look the address asks for. */
export const parseLook = (value: string | null): 'name' | 'icon' | null => (value === 'name' || value === 'icon' ? value : null);

const lookDialog = (p: ProjectLink, title: string, body: Html): Html => html`<div class="scrim" aria-hidden="true"></div><dialog class="alert wizard" open role="dialog" aria-modal="true" aria-labelledby="wizard-title">
<div class="wizard-head"><h2 id="wizard-title">${title}</h2><a class="wizard-close" href="${base(p)}" aria-label="${M().connect.close}" title="${M().connect.close}">${icon('x')}</a></div>${body}</dialog>`;

/** The name the dashboard shows: a form for a signed-in person, otherwise the command. `folder` is the project's own name. */
export function nameDialog(p: ProjectLink, folder: string, signedIn: boolean): Html {
  const m = M().look;
  return lookDialog(
    p,
    m.nameTitle,
    signedIn
      ? html`<p>${m.nameText}</p><form method="post" action="${page(p, 'name')}"><label class="field-label" for="look-name">${m.nameLabel}</label><input type="text" id="look-name" name="name" value="${p.name === folder ? '' : p.name}" placeholder="${folder}" maxlength="${String(MAX_TITLE)}" autocomplete="off" autofocus>
<p class="hint">${m.nameEmpty(folder)}</p><div class="alert-actions"><a class="button" href="${base(p)}?look=icon">${icon('sparkles')}<span>${m.iconButton}</span></a><span class="grow"></span><a class="button" href="${base(p)}">${M().server.cancel}</a><button class="primary">${m.save}</button></div></form>`
      : html`<p>${m.nameText}</p><p>${m.inTerminal}</p><pre>projectbrain projects rename ${p.uid.slice(0, 8)} "${m.nameExample}"</pre>`,
  );
}

/**
 * A ready message for the person's agent, which draws the icon and saves it. The dialog holds no
 * form, so with Live on the icon shows here as soon as the file is there.
 */
export function iconDialog(p: ProjectLink, found: ProjectIcon | 'unusable' | null): Html {
  const m = M().look;
  const [svg] = ICON_FILES;
  return lookDialog(
    p,
    m.iconTitle,
    html`<div class="look-now">${avatar(p, 'lg')}<p>${found === null ? m.iconNone : found === 'unusable' ? m.iconUnusable : m.iconNow(html`<code>${found.path}</code>`)}</p></div>
<p>${m.iconText}</p><pre class="message">${m.iconMessage(svg.path, p.root)}</pre><p class="hint">${m.iconCopy}</p>
<div class="alert-actions"><a class="button primary" href="${base(p)}">${M().connect.close}</a></div>`,
  );
}

/** Something went wrong and nothing (or not everything) changed: say what, with one way out. */
export function errorDialog(p: ProjectLink, message: string): Html {
  const m = M().server;
  return alertDialog(m.errorTitle, html`<p id="alert-text">${message}</p><div class="alert-actions"><a class="button primary" href="${page(p, 'approvals')}" autofocus>${m.ok}</a></div>`, 'danger');
}

/**
 * The steps that make ProjectBrain useful in a new project, shown on the overview until all are
 * done: an agent connected, a context delivered, a task, an approved rule or decision. Each open
 * step says what completes it and links to the page or command.
 */
function gettingStarted(p: ProjectLink, s: ProjectSummary, agents: AgentActivity[], contexts: number, pendingApprovals: number): Html | '' {
  const m = M().start;
  const totalTasks = Object.values(s.tasks).reduce((a, b) => a + b, 0);
  const steps: Array<{ done: boolean; title: string; body: Html }> = [
    {
      done: agents.some((a) => a.sessions > 0) || contexts > 0,
      title: m.connectTitle,
      body: html`<p>${m.connectText}</p><p class="card-action"><a class="button primary" href="${base(p)}?connect=1">${icon('link')}<span>${M().connect.open}</span></a></p>`,
    },
    {
      done: contexts > 0,
      title: m.contextTitle,
      body: html`<p>${m.contextText} <a href="${page(p, 'savings')}">${m.contextLink}</a></p>`,
    },
    {
      done: totalTasks > 0,
      title: m.taskTitle,
      body: html`<p>${m.taskText}</p>`,
    },
    {
      done: s.decisions.active + s.rules.active > 0,
      title: m.approveTitle,
      body: pendingApprovals > 0
        ? html`<p>${m.approveWaiting(pendingApprovals)} <a href="${page(p, 'approvals')}">${m.approveLink}</a></p>`
        : html`<p>${m.approveNone}</p><pre>${cmd(p, 'rules propose "Never edit applied migrations"')}</pre>`,
    },
  ];
  const done = steps.filter((x) => x.done).length;
  if (done === steps.length) return '';
  return html`<section class="card start" aria-labelledby="start-title"><div class="start-head"><h2 id="start-title">${m.title}</h2><span class="start-progress">${m.progress(done, steps.length)}</span></div>
<ol class="steps">${steps.map(
    (x) => html`<li class="${x.done ? 'done' : 'open'}"><span class="step-mark" aria-hidden="true">${x.done ? icon('check') : ''}</span><div class="step-body"><strong>${x.title}</strong>${x.done ? html` <span class="sr">${m.done}</span>` : x.body}</div></li>`,
  )}</ol><p class="hint">${m.hide}</p></section>`;
}

/** How many waiting requests and questions the overview shows. */
const WAITING_SHOWN = 5;
/** Weeks in the overview's activity map: half a year. */
const PULSE_WEEKS = 26;

const LOBE_PAGE: Record<Lobe, 'decisions' | 'rules' | 'tasks' | 'memory' | 'notes' | 'approvals'> = { decisions: 'decisions', rules: 'rules', tasks: 'tasks', memory: 'memory', notes: 'notes', waiting: 'approvals' };

/**
 * The opening of the overview: what the agents did since the person was last here, in one sentence,
 * what waits for the person, and the project's records as a turning brain with its legend. `since`
 * is the last visit; without one the last 24 hours are told.
 */
function opening(ctx: ProjectContext, p: ProjectLink, s: ProjectSummary, since: string | null): Html {
  const mm = M();
  const m = mm.recap;
  const h = mm.hero;
  const from = since ?? new Date(Date.now() - 86_400_000).toISOString();
  const r = recapSince(ctx, from);
  const parts = [
    r.finished ? m.finished(r.finished) : '',
    r.toReview ? m.toReview(r.toReview) : '',
    r.decisions ? m.proposals(r.decisions) : '',
    r.questions ? m.questions(r.questions) : '',
    r.notes ? m.notes(r.notes) : '',
  ].filter(Boolean);
  const names = r.agents.slice(0, 3).map(agentName);
  const told =
    r.events === 0
      ? html`<p class="hero-text">${h.quiet}</p><p class="hero-more">${h.quietText}</p>`
      : html`<p class="hero-when">${r.agents.length ? html`<span class="faces">${r.agents.slice(0, 3).map((a) => agentAvatar(a, 'sm'))}</span>` : ''}<span>${since === null ? m.day : m.away(ago(since))}</span></p>
<p class="hero-text">${m.who(names, r.agents.length - names.length, num(r.events))}${M().common.stop}</p>${parts.length ? html`<p class="hero-more">${m.did(parts)}</p>` : ''}`;
  const { pending } = s.approvals;
  const asks = s.questions.open;
  const counts = lobeCounts(ctx, s);
  const per = recordsPerPoint(counts);
  return html`<section class="hero"><div class="hero-words"><h1 class="sr">${mm.tabs.overview}</h1>${told}
<div class="hero-do">${pending ? html`<a class="go" href="${page(p, 'approvals')}">${h.decide(num(pending), pending === 1)}${icon('arrow-right')}</a>` : ''}${asks ? html`<a class="${pending ? 'also' : 'go'}" href="${page(p, 'questions')}">${h.answer(num(asks), asks === 1)}${pending ? '' : icon('arrow-right')}</a>` : ''}${pending + asks === 0 ? html`<span class="calm">${icon('check')}${h.calm}</span>` : ''}<a class="also" href="${page(p, 'journal')}">${m.link}</a></div>
<ul class="lobes" aria-label="${h.legend}">${LOBES.map((l) => html`<li><a class="k-${l}" href="${page(p, l === 'waiting' && pending === 0 ? 'questions' : LOBE_PAGE[l])}"><strong>${num(counts[l])}</strong><span>${l === 'waiting' ? h.waiting : l === 'tasks' ? mm.tabs.tasks : mm.sub[l]}</span></a></li>`)}</ul></div>
<div class="hero-brain">${brainModel(counts)}<p>${h.scale(num(per), per === 1)}</p></div></section>`;
}

/** Agents, tokens, the plan and the health of the project as four tiles, each the door to its page. */
function tiles(ctx: ProjectContext, p: ProjectLink, s: ProjectSummary, agents: AgentActivity[], now: Map<string, Html>, savings: TokenSavings): Html {
  const mm = M();
  const h = mm.hero;
  const doctor = quickHealth(ctx, p);
  const phases = listPhases(ctx);
  const total = phases.length || TASK_STATUSES.reduce((n, x) => n + s.tasks[x], 0);
  const done = phases.length ? phases.filter((x) => x.status === 'done').length : s.tasks.done;
  const passed = doctor.checks.filter((c) => c.level === 'ok').length;
  const tone = { ok: 'done', warn: 'in_review', error: 'blocked' } as const;
  const state = doctor.errors ? mm.overview.errors(doctor.errors) : doctor.warnings ? mm.overview.warnings(doctor.warnings) : mm.overview.healthy;
  const door = html`<span class="door" aria-hidden="true">${icon('arrow-up-right')}</span>`;
  return html`<div class="tiles"><section class="tile people-tile">${agentsBox(p, agents, now)}</section>
<a class="tile lilac" href="${page(p, 'savings')}"><h2>${h.tokens}</h2>${door}<strong class="tile-number">${savings.deliveredTokens ? `~${compact(savings.deliveredTokens)}` : '0'}</strong><span class="tile-note">${savings.deliveredTokens ? h.tokensNote : mm.savings.spotEmpty}</span>${tokenBars(ctx, 30)}</a>
<a class="tile sky" href="${page(p, phases.length ? 'phases' : 'tasks')}"><h2>${phases.length ? h.phases : h.tasks}</h2>${door}<strong class="tile-number">${num(done)}<small>/${num(total)}</small></strong><span class="tile-note">${phases.length ? h.phasesNote(num(total - done)) : h.tasksNote(num(total - done))}</span>${blocks(done, total)}</a>
<a class="tile ${doctor.errors ? 'coral' : 'mint'}" href="${page(p, 'health')}"><h2>${mm.overview.health}</h2>${door}${gauge(doctor.checks.map((c) => ({ tone: tone[c.level], label: mm.health.checks[c.name]?.title ?? c.name })), `${passed}/${doctor.checks.length}`, h.checks)}<span class="tile-note">${state}</span></a></div>`;
}

/** Half a year of the project as a map of days; each day opens its part of the journal. */
function pulse(ctx: ProjectContext, p: ProjectLink): Html | '' {
  const days = activityByDay(ctx, PULSE_WEEKS * 7);
  if (days.length === 0) return '';
  const m = M().charts;
  const total = days.reduce((a, d) => a + d.events, 0);
  return html`<section class="pulse-box"><div class="section-head"><h2>${m.pulseTitle}</h2><span class="aside muted">${m.pulseSum(num(total), num(days.length))}</span></div>
<div class="card">${heatmap(new Map(days.map((d) => [d.day, d.events])), PULSE_WEEKS, (day) => `${page(p, 'journal')}?from=${day}&to=${day}`)}</div></section>`;
}

/**
 * The health badge's checks read the whole database, so they run again only when its files changed
 * (or after ten minutes, for what depends on time). The Health page always runs them.
 */
const HEALTH_MAX_AGE_MS = 10 * 60_000;
const healthOf = new Map<string, { stamp: string; at: number; result: DoctorResult }>();
function quickHealth(ctx: ProjectContext, p: ProjectLink): DoctorResult {
  const file = ctx.conn.sqlite.name;
  const stamp = [file, `${file}-wal`]
    .map((f) => statSync(f, { throwIfNoEntry: false }))
    .map((x) => (x && x.size > 0 ? `${x.mtimeMs}:${x.size}` : '-'))
    .join('|');
  const known = healthOf.get(p.uid);
  if (known && known.stamp === stamp && Date.now() - known.at < HEALTH_MAX_AGE_MS) return known.result;
  const result = runDoctor(ctx, { checkSources: false, quickJournal: true });
  healthOf.set(p.uid, { stamp, at: Date.now(), result });
  return result;
}

export function overviewPage(ctx: ProjectContext, p: ProjectLink, panel?: ApprovalPanel, links: Array<LinkView & { href: string | null }> = [], dialog?: Html, since: string | null = null): Html {
  const mm = M();
  const m = mm.overview;
  const s = getSummary(ctx);
  const next = nextWork(ctx);
  // A few of what waits; the rest is one click away, so a long queue does not make a long page.
  const waiting = pageApprovals(ctx, { statuses: ['pending'] }, { limit: WAITING_SHOWN, oldestFirst: true });
  const pending = waiting.items;
  const stuck = pageQuestions(ctx, { statuses: ['open'], blocking: true }, { limit: WAITING_SHOWN });
  const blocking = stuck.items;
  const savings = tokenSavings(ctx, { recent: 0 });
  const agents = agentActivity(ctx);
  const waitingCount = waiting.total + stuck.total;
  // A live page carries no form (and a page with one is not live), so there the decisions are one
  // click away and this page goes on updating; otherwise it would stop at the first proposal.
  const elsewhere = view.live && panel?.signedIn === true;
  const forms = elsewhere ? undefined : panel;
  const token = answerToken(p, blocking, forms);

  // Current work as lanes of task cards, like the board: the most useful thing on the page.
  const limit = 4;
  const workers = taskWorkers(ctx, [...next.inProgress.slice(0, limit), ...next.inReview.slice(0, limit)].map((t) => t.ref));
  const lanes = ([['in_progress', next.inProgress], ['in_review', next.inReview], ['ready', next.ready], ['blocked', next.blocked]] as const)
    .filter(([status, list]) => status !== 'blocked' || list.length > 0)
    .map(
      ([status, list]) => html`<section class="col ${status}"><h3>${statusIcon(status)}<span>${mm.column[status] ?? status}</span><span class="count">${list.length}</span></h3>
${list.length ? list.slice(0, limit).map((t) => taskCard(ctx, p, t, undefined, undefined, workers.get(t.ref))) : html`<p class="col-empty">${mm.tasks.empty}</p>`}${list.length > limit ? html`<a class="col-more" href="${page(p, 'tasks')}">${m.more(list.length - limit)}</a>` : ''}</section>`,
    );
  const openTasks = next.inProgress.length + next.inReview.length + next.ready.length + next.blocked.length + next.waiting.length;
  const stack = [...s.stack.languages, ...s.stack.frameworks, ...s.stack.packageManagers, ...s.stack.tools];

  return projectPage(
    ctx,
    p,
    '',
    mm.tabs.overview,
    html`${tiles(ctx, p, s, agents, nowOn(p, [...next.inProgress, ...next.inReview], workers), savings)}
${waitingCount ? html`<section class="attention"><div class="section-head"><h2>${m.waitingTitle}</h2>${pending.length ? foldToggle() : ''}</div>${pending.length ? decisionCard(ctx, p, pending, forms, false, elsewhere) : ''}
${blocking.length ? html`<div class="asks">${blocking.map((q) => askCard(ctx, p, q, undefined, token, elsewhere))}</div>` : ''}
${waiting.total > pending.length || stuck.total > blocking.length ? html`<p class="more-waiting">${waiting.total > pending.length ? html`<a href="${page(p, 'approvals')}">${m.moreRequests(num(waiting.total - pending.length))}</a>` : ''}${stuck.total > blocking.length ? html`<a href="${page(p, 'questions')}">${m.moreQuestions(num(stuck.total - blocking.length))}</a>` : ''}</p>` : ''}</section>` : ''}
${gettingStarted(p, s, agents, savings.deliveries, waiting.total)}
<div class="section-head"><h2>${m.nextWork}</h2>${openTasks ? html`<a href="${page(p, 'tasks')}">${m.allOpen(openTasks)}</a>` : ''}</div>
${openTasks
    ? html`<div class="board work">${lanes}</div>`
    : html`<div class="idle"><h3>${m.idleTitle}</h3><p>${m.idleText}</p><a class="button" href="${page(p, 'tasks')}">${mm.tabs.tasks}</a></div>`}
${phasesBox(ctx, p)}
<div class="twin">${pulse(ctx, p)}${activityFeed(ctx, p)}</div>
<section class="about-project"><div class="section-head"><h2>${mm.hero.project}</h2></div><div class="card"><div class="look">${avatar(p, 'lg')}<strong>${p.name}</strong><a class="button" href="${base(p)}?look=name">${icon('pencil')}<span>${mm.look.rename}</span></a><a class="button" href="${base(p)}?look=icon">${icon('sparkles')}<span>${mm.look.iconButton}</span></a></div><p>${m.stack}: ${stack.length ? stack.join(', ') : m.notDetected}</p><p class="muted">${m.lastCheck} ${time(s.lastCheckAt)}</p>
${links.length
    ? html`<h3>${m.linkedTitle}</h3><p class="small muted">${m.linkedText}</p><ul class="plain">${links.map(
        (l) => html`<li>${l.href ? html`<a href="${l.href}">${l.name}</a>` : html`${l.name} ${pill('stale', m.linkNotFound)}`}</li>`,
      )}</ul>`
    : ''}</div></section>`,
    { dialog, hero: opening(ctx, p, s, since) },
  );
}

/** Journal events worth showing a person on the overview; scans and captures are left to the journal page. */
const FEED_TYPES = new Set([
  'task.created', 'task.status_changed', 'task.evidence_added', 'handoff.noted',
  'decision.proposed', 'decision.approved', 'decision.rejected', 'rule.proposed', 'rule.approved', 'rule.rejected', 'memory.stale', 'import.applied',
]);

/** Recent activity as a timeline: who did what, with the task or decision it touched. */
function activityFeed(ctx: ProjectContext, p: ProjectLink): Html | '' {
  const mm = M();
  const events = listEvents(ctx, { limit: 150 }).filter((e) => FEED_TYPES.has(e.type)).slice(0, 8);
  if (!events.length) return '';
  const items = events.map((e) => {
    const t = tell(ctx, p, e);
    return html`<li class="tl">${t.agent ? agentAvatar(e.actor, 'xs') : html`<span class="tl-mark" aria-hidden="true">${icon(t.glyph)}</span>`}<div class="tl-body"><span class="tl-line"><strong>${M().common.actor(t.who)}</strong> <span>${t.sentence}</span></span>${t.title ? html` <span class="tl-title">${t.title}</span>` : ''}</div><span class="tl-when">${time(e.createdAt)}</span></li>`;
  });
  return html`<section class="feed"><div class="section-head"><h2>${mm.overview.feedTitle}</h2><a href="${page(p, 'journal')}">${mm.sub.journal}</a></div><ol class="timeline">${items}</ol></section>`;
}

/** Most criteria drawn one by one; more than this stay a number. */
const MARKS_MAX = 12;

/**
 * What is really known about a task's progress. Evidence usually arrives at the end, so a
 * percentage would sit at 0 and jump to 100: the card shows one mark per acceptance criterion,
 * filled when there is evidence for it, and says so in words.
 */
function proofLine(t: TaskView, met: number, total: number): Html | '' {
  const m = M().tasks;
  if (total === 0) return '';
  if (t.status === 'done') return html`<span class="proof all">${icon('check')}<span>${m.allProven(total)}</span></span>`;
  const started = t.status === 'in_progress' || t.status === 'in_review' || met > 0;
  if (!started) return html`<span class="proof">${m.criteria(total)}</span>`;
  const marks = total <= MARKS_MAX ? html`<span class="marks" aria-hidden="true">${Array.from({ length: total }, (_, i) => html`<i class="${i < met ? 'on' : ''}"></i>`)}</span>` : '';
  return html`<span class="proof">${marks}<span>${met === 0 ? m.noneProven(total) : m.proven(met, total)}</span></span>`;
}

/**
 * A board card: labels, title, a line of the description, criteria progress, and who made it when.
 * The board passes the progress it already counted; without it the card looks it up.
 */
function taskCard(ctx: ProjectContext, p: ProjectLink, t: TaskView, progress?: { met: number; total: number }, id?: string, worker?: TaskWorker): Html {
  const m = M();
  const total = progress?.total ?? t.acceptanceCriteria.length;
  const met = progress?.met ?? (total === 0 ? 0 : t.status === 'done' ? total : getTaskDetail(ctx, parseRef(t.ref, 'task').id).gate.criteria.filter((c) => c.evidence.length > 0).length);
  const labels = [
    t.phase ? html`<span class="tag phase">${t.phase}</span>` : '',
    t.requiresReview && t.status !== 'done' ? html`<span class="tag review">${m.tasks.needsReview}</span>` : '',
    t.dependsOn.length && t.status !== 'done' ? html`<span class="tag after">${m.tasks.after(t.dependsOn.join(', '))}</span>` : '',
  ].filter((x) => x !== '');
  const live = worker?.active === true;
  // Who is on it: the agent behind the latest step (pulsing while active), else who created it.
  const foot = worker
    ? html`<span class="task-foot${live ? ' on-it' : ''}" title="${live ? m.tasks.workingTitle(agentName(worker.actor)) : m.tasks.workedTitle(agentName(worker.actor), ago(worker.touchedAt))}">${agentAvatar(worker.actor, 'xs')}<span class="who">${agentName(worker.actor)}</span>${live ? html`<span class="working"><span class="pulse" aria-hidden="true"></span>${m.tasks.workingNow}</span>` : html`<span class="when">${ago(worker.touchedAt)}</span>`}</span>`
    : html`<span class="task-foot">${agentAvatar(t.createdBy, 'xs')}<span class="who">${agentName(t.createdBy)}</span><span class="when">${ago(t.updatedAt)}</span></span>`;
  return html`<a class="task${live ? ' on-it' : ''}"${id ? html` id="${id}"` : ''} data-key="${t.ref}" href="${taskHref(p, t.ref)}"><span class="tags"><span class="tag key">${t.ref}</span>${labels}</span>
<span class="title">${t.title}</span>${t.description ? html`<span class="desc">${t.description}</span>` : ''}
${proofLine(t, met, total)}${worker && t.status !== 'done' ? html`<span class="last-step">${m.tasks.lastStep(actionLabel(worker.step), ago(worker.touchedAt))}</span>` : ''}
${foot}</a>`;
}

/** Board state from the query string: filters, and how many cards each column shows. */
export interface BoardQuery {
  text: string;
  phase: string;
  by: string;
  review: boolean;
  limits: Partial<Record<TaskStatus, number>>;
}

export function parseBoardQuery(params: URLSearchParams): BoardQuery {
  const limits: Partial<Record<TaskStatus, number>> = {};
  for (const status of TASK_STATUSES) {
    const n = Number(params.get(status));
    if (Number.isInteger(n) && n > BOARD_PAGE) limits[status] = Math.min(n, BOARD_MAX);
  }
  return {
    text: (params.get('q') ?? '').trim().slice(0, 200),
    phase: params.get('phase') ?? '',
    by: params.get('by') ?? '',
    review: params.get('review') === '1',
    limits,
  };
}

/** The board's address with these filters and limits; columns at the default limit are left out. */
function boardHref(p: ProjectLink, q: BoardQuery, anchor = ''): string {
  const u = new URLSearchParams();
  if (q.text) u.set('q', q.text);
  if (q.phase) u.set('phase', q.phase);
  if (q.by) u.set('by', q.by);
  if (q.review) u.set('review', '1');
  for (const status of TASK_STATUSES) if ((q.limits[status] ?? BOARD_PAGE) > BOARD_PAGE) u.set(status, String(q.limits[status]));
  const search = u.toString();
  return `${page(p, 'tasks')}${search ? `?${search}` : ''}${anchor ? `#${anchor}` : ''}`;
}

export function tasksPage(ctx: ProjectContext, p: ProjectLink, query: BoardQuery = parseBoardQuery(new URLSearchParams())): Html {
  const m = M();
  const phases = listPhases(ctx);
  const creators = taskCreators(ctx);
  // Only values the page offered count; anything else is ignored rather than refused.
  const phase = phases.find((ph) => ph.ref === query.phase);
  const by = creators.includes(query.by) ? query.by : '';
  const q: BoardQuery = { ...query, phase: phase?.ref ?? '', by };
  const filtered = Boolean(q.text || q.phase || q.by || q.review);
  const board = taskBoard(ctx, {
    filter: { text: q.text || undefined, phaseId: phase ? parseRef(phase.ref, 'phase').id : undefined, createdBy: by || undefined, review: q.review || undefined },
    limits: q.limits,
  });
  if (board.all === 0) {
    return projectPage(ctx, p, 'tasks', m.tabs.tasks, html`<div class="card"><p>${m.tasks.none}</p></div>`, { sub: m.about.tasks });
  }
  const column = (status: string) => m.column[status] ?? status;
  const active = [q.phase, q.by, q.review].filter(Boolean).length;
  const extra = [
    phases.length ? selectField('phase', m.tasks.phase, m.tasks.allPhases, phases.map((ph) => [ph.ref, `${ph.key ?? ph.ref} ${ph.name}`]), q.phase) : '',
    creators.length > 1 ? selectField('by', m.tasks.agent, m.tasks.allAgents, creators.map((c) => [c, personName(c)]), q.by) : '',
    html`<label class="toggle"><input type="checkbox" name="review" value="1"${q.review ? html` checked` : ''}> ${m.tasks.needsReview}</label>`,
  ].filter((x): x is Html => x !== '');
  const without = (change: Partial<BoardQuery>, label: string) => html`<a class="chip-x" href="${boardHref(p, { ...q, ...change })}" title="${m.list.remove}">${label}${icon('x')}</a>`;
  const chips = [
    q.text ? without({ text: '' }, `“${q.text}”`) : '',
    phase ? without({ phase: '' }, `${m.tasks.phase}: ${phase.key ?? phase.ref}`) : '',
    q.by ? without({ by: '' }, `${m.tasks.agent}: ${personName(q.by)}`) : '',
    q.review ? without({ review: false }, m.tasks.needsReview) : '',
  ].filter((x) => x !== '');
  const filters = html`<div class="list-bar"><form class="filters" method="get" action="${page(p, 'tasks')}" role="search">
<label class="field">${icon('search')}<input type="search" name="q" value="${q.text}" placeholder="${m.tasks.filterText}" aria-label="${m.tasks.filterText}" maxlength="200"></label>${filterPanel(extra, active)}</form>
${filtered ? html`<p class="board-result small muted" role="status">${m.tasks.matching(board.matching, board.all)}</p>` : ''}</div>
${chips.length ? html`<p class="chips">${chips}${chips.length > 1 ? html`<a class="clear" href="${page(p, 'tasks')}">${m.tasks.clear}</a>` : ''}</p>` : ''}`;

  // The usual flow is always on the board, so a task's next step has a visible place; blocked
  // appears only when something is blocked.
  const shown = board.columns.filter((c) => c.status !== 'blocked' || c.total > 0);
  // Who is on the cards in progress and in review, from the journal (only the cards shown).
  const workers = taskWorkers(ctx, board.columns.filter((c) => c.status === 'in_progress' || c.status === 'in_review').flatMap((c) => c.cards.map((x) => x.task.ref)));
  const cols = shown.map(({ status, total, cards }) => {
    const limit = q.limits[status] ?? BOARD_PAGE;
    const more = total - cards.length;
    const next = Math.min(limit + BOARD_PAGE, BOARD_MAX);
    const loadMore =
      more > 0 && cards.length < BOARD_MAX
        ? html`<a class="col-more" href="${boardHref(p, { ...q, limits: { ...q.limits, [status]: next } }, `${status}-${cards.length + 1}`)}">${m.tasks.loadMore(Math.min(BOARD_PAGE, more), more)}</a>`
        : more > 0
          ? html`<p class="col-more">${m.tasks.narrow(more)}</p>`
          : '';
    return html`<section class="col ${status}" id="col-${status}"><h3>${statusIcon(status)}<span>${column(status)}</span><span class="count" title="${m.tasks.shownOf(cards.length, total)}">${total}</span></h3>
<div class="col-cards">${cards.length ? cards.map((c, n) => taskCard(ctx, p, c.task, { met: c.met, total: c.total }, `${status}-${n + 1}`, workers.get(c.task.ref))) : html`<p class="col-empty">${filtered ? m.tasks.noMatch : m.tasks.empty}</p>`}</div>${loadMore}</section>`;
  });
  const done = board.columns.find((c) => c.status === 'done');
  return projectPage(
    ctx,
    p,
    'tasks',
    m.tabs.tasks,
    html`${filters}<div class="board">${cols}</div>`,
    { sub: html`${m.about.tasks} <span class="nowrap">${m.tasks.sub(board.matching - (done?.total ?? 0), done?.total ?? 0)}${M().common.stop}</span>` },
  );
}

/** The way a task goes; review only when it needs one or went there. */
const WAY: TaskStatus[] = ['backlog', 'ready', 'in_progress', 'in_review', 'done'];

/**
 * How far a task is, as the steps it really took: when it reached each stage and who moved it,
 * from the journal. This says more than a percentage, which only moves when evidence arrives.
 */
function journey(t: TaskView, steps: TaskStep[], met: number, total: number): Html {
  const m = M();
  const reached = new Map<string, TaskStep>();
  for (const x of steps) if (x.type === 'task.status_changed' && x.to) reached.set(x.to, x);
  const at = t.status === 'blocked' ? WAY.findLastIndex((x) => reached.has(x)) : WAY.indexOf(t.status);
  const first = steps[0];
  const way = WAY.filter((x) => x !== 'in_review' || t.requiresReview || t.status === 'in_review' || reached.has(x)).filter((x) => x !== 'backlog' || t.status === 'backlog' || reached.has(x) || !reached.size);
  return html`<ol class="journey card">${way.map((x) => {
    const i = WAY.indexOf(x);
    const state = i < at || t.status === 'done' ? 'past' : i === at ? 'here' : 'next';
    const step = state === 'next' ? undefined : reached.get(x);
    const note = step ? html`${personName(step.actor)}, ${time(step.at)}` : state === 'next' ? '' : x === way[0] && first ? html`${personName(t.createdBy)}, ${time(t.createdAt)}` : '';
    return html`<li class="${state} ${x}"${state === 'here' ? html` aria-current="step"` : ''}><span class="j-mark" aria-hidden="true">${state === 'past' ? icon('check') : ''}</span><strong>${m.column[x] ?? x}</strong><span class="j-note">${note}</span>${state === 'here' && x === 'in_progress' && total ? html`<span class="j-note">${met === 0 ? m.tasks.noneProven(total) : m.tasks.proven(met, total)}</span>` : ''}</li>`;
  })}${t.status === 'blocked' ? html`<li class="here blocked" aria-current="step"><span class="j-mark" aria-hidden="true">${icon('ban')}</span><strong>${m.column.blocked}</strong><span class="j-note">${reached.has('blocked') ? time(reached.get('blocked')!.at) : ''}</span></li>` : ''}</ol>`;
}

export function taskPage(ctx: ProjectContext, p: ProjectLink, id: number): Html {
  const mm = M();
  const m = mm.task;
  const d = mm.detail;
  const detail = getTaskDetail(ctx, id);
  const t = detail.task;
  const notes = listHandoffs(ctx, { taskId: id, limit: 50 }).slice().reverse();
  const met = detail.gate.criteria.filter((c) => c.evidence.length > 0).length;
  const total = detail.gate.criteria.length;
  const criteria = detail.gate.criteria.map(
    (c) => html`<li><span class="check ${c.evidence.length ? 'yes' : 'no'}" role="img" aria-label="${c.evidence.length ? '✓' : '✗'}">${icon(c.evidence.length ? 'check' : 'x')}</span><span>${c.text}${c.evidence.length ? html` <span class="muted">(${c.evidence.join(', ')})</span>` : ''}</span></li>`,
  );
  const evidence = detail.evidence.map(
    (e) => html`<tr><td class="ref">${e.ref}</td><td>${m.kinds[e.kind] ?? e.kind}</td><td>${e.summary}${e.details ? html`<pre>${e.details}</pre>` : ''}</td><td>${e.current ? m.roundN(e.round) : html`<span class="muted">${m.roundOld(e.round)}</span>`}</td><td>${agentName(e.createdBy)}<br><span class="muted">${time(e.createdAt)}</span></td></tr>`,
  );
  const link = (l: { ref: string; title: string; status: string }) => html`<li><a href="${taskHref(p, l.ref)}"><span class="ref">${l.ref}</span> ${l.title}</a> ${pill(l.status)}</li>`;
  const prop = (label: string, value: Html | string) => html`<dt>${label}</dt><dd>${value}</dd>`;
  const steps = taskSteps(ctx, id);
  const history = steps.slice().reverse();
  const main = html`${journey(t, steps, met, total)}
${detail.pendingReview ? html`<div class="card attn">${m.waitingReview} <a class="turn" href="${page(p, 'approvals')}/${detail.pendingReview}">${detail.pendingReview}</a> <code>${cmd(p, `review show ${detail.pendingReview}`)}</code></div>` : ''}
${t.description ? html`<h2>${d.description}</h2><div class="card"><div class="text">${t.description}</div></div>` : ''}
<h2>${m.criteria}</h2>
<div class="card">
${total ? html`<p class="small muted">${d.criteriaMet(met, total)}</p><ul class="checklist">${criteria}</ul>` : html`<p class="muted">${m.noCriteria}</p>`}
<p>${detail.gate.passed ? pill('ok', m.readyToFinish) : pill('warn', m.notFinished)}</p>
${detail.gate.passed ? '' : html`<ul class="plain small">${detail.gate.unmet.map((u) => html`<li>${u}</li>`)}</ul>`}
</div>
${evidence.length ? html`<h2>${m.evidence}</h2><div class="scroll"><table><thead><tr><th>${m.ref}</th><th>${m.kind}</th><th>${m.summary}</th><th>${m.round}</th><th>${m.by}</th></tr></thead><tbody>${evidence}</tbody></table></div>` : ''}
${notes.length ? html`<h2>${m.notes}</h2>${messages(p, notes, false)}` : ''}
${history.length ? html`<details class="card"><summary>${m.history(history.length)}</summary><ol class="timeline plainer">${history.map((x) => html`<li class="tl">${x.actor.startsWith('agent:') ? agentAvatar(x.actor, 'xs') : html`<span class="tl-mark" aria-hidden="true">${icon('activity')}</span>`}<div class="tl-body"><strong>${personName(x.actor)}</strong> ${actionLabel(x.type)}${x.to ? html`: ${mm.column[x.to] ?? x.to}` : ''}</div><span class="tl-when">${time(x.at)}</span></li>`)}</ol></details>` : ''}`;
  const side = html`<aside class="card details"><h2>${d.title}</h2><dl class="props">
${prop(d.status, pill(t.status))}
${prop(d.phase, detail.phase ? html`<a href="${phaseHref(p, detail.phase.ref)}">${detail.phase.name}</a>` : d.none)}
${prop(d.review, t.requiresReview ? d.reviewRequired : d.reviewNotRequired)}
${prop(d.createdBy, personName(t.createdBy))}
${prop(d.created, when(t.createdAt))}
${prop(d.updated, when(t.updatedAt))}
${prop(d.version, String(t.version))}
</dl>
${detail.dependsOn.length ? html`<h3>${m.dependsOn}</h3><ul class="plain">${detail.dependsOn.map(link)}</ul>` : ''}
${detail.dependents.length ? html`<h3>${m.neededBy}</h3><ul class="plain">${detail.dependents.map(link)}</ul>` : ''}
</aside>`;
  return projectPage(ctx, p, 'tasks', t.title, html`<div class="issue"><div class="issue-main">${main}</div>${side}</div>`, {
    trail: [[mm.tabs.tasks, page(p, 'tasks')], [t.ref, null]],
  });
}

/** Waiting requests on one page of the approvals; more of them get their own pages. */
const PENDING_SHOWN = 25;

export function approvalsPage(ctx: ProjectContext, p: ProjectLink, panel?: ApprovalPanel, flash?: Html, dialog?: Html, params: URLSearchParams = new URLSearchParams()): Html {
  const mm = M();
  const m = mm.approvals;
  const path = page(p, 'approvals');
  const waitingPage = Number(params.get('waiting'));
  const waiting = pageApprovals(ctx, { statuses: ['pending'] }, { limit: PENDING_SHOWN, page: Number.isSafeInteger(waitingPage) ? waitingPage : 1, oldestFirst: true });
  const pending = waiting.items;
  const quick: QuickFilter = {
    name: 'result',
    label: m.status,
    options: [
      ['', mm.list.all, waiting.all - (waiting.counts.pending ?? 0)],
      ['approved', statusLabel('approved'), waiting.counts.approved ?? 0],
      ['rejected', statusLabel('rejected'), waiting.counts.rejected ?? 0],
    ],
  };
  const fields: FilterField[] = [
    { name: 'target', label: m.about, kind: 'select', options: APPROVAL_TARGETS.map((x) => [x, m.kinds[x] ?? x]) },
    { name: 'was', label: mm.list.otherStatus, kind: 'select', options: statusOptions(['withdrawn']) },
  ];
  const s: ListState = readList(params, fields, quick);
  const one = s.values['was'] || s.values['result'];
  const r = pageApprovals(ctx, { text: s.text, target: (s.values['target'] || undefined) as ApprovalTarget | undefined, statuses: one ? [one as ApprovalStatus] : ['approved', 'rejected', 'withdrawn'] }, pageRequest(s));
  const rows = r.items.map(
    (a) => html`<tr class="${a.status}"><td class="ref">${a.ref}</td><td class="cell-main"><a class="cell-title" href="${path}/${a.ref}">${requestTitle(a)}</a>${a.resolutionReason ? html`<div class="cell-sub">${a.resolutionReason}</div>` : ''}</td><td>${pill(a.status)}</td><td class="opt">${a.resolvedBy ? personName(a.resolvedBy) : '-'}</td><td class="opt nowrap">${time(a.resolvedAt ?? a.createdAt)}</td></tr>`,
  );
  const hasHistory = waiting.all > (waiting.counts.pending ?? 0);
  const waitingHref = (n: number) => `${path}${n > 1 ? `?waiting=${n}` : ''}`;
  return projectPage(
    ctx,
    p,
    'approvals',
    mm.sub.approvals,
    html`${flash ?? ''}
${pending.length ? html`<div class="section-head first"><h2>${mm.overview.waitingTitle}${waiting.pages > 1 ? html` <span class="count">${num(waiting.total)}</span>` : ''}</h2>${foldToggle()}</div>${decisionCard(ctx, p, pending, panel)}${waiting.pages > 1 ? html`<p class="more-waiting">${waiting.page > 1 ? html`<a href="${waitingHref(waiting.page - 1)}">${mm.list.previous}</a>` : ''}<span class="muted">${m.waitingPage(waiting.page, waiting.pages)}</span>${waiting.page < waiting.pages ? html`<a href="${waitingHref(waiting.page + 1)}">${mm.list.next}</a>` : ''}</p>` : ''}` : html`<p class="empty">${m.nothing}</p>`}
<h2>${m.history}</h2>
${hasHistory ? html`${listBar(path, s, m.search, fields, quick)}${rows.length ? html`<div class="scroll rows"><table><thead><tr><th>${m.ref}</th><th>${m.summary}</th><th>${m.status}</th><th class="opt">${m.resolved}</th><th class="opt">${mm.list.when}</th></tr></thead><tbody>${rows}</tbody></table></div>${pager(path, s, r, quick)}` : emptyList(path, true, '')}` : html`<p class="empty">${m.noResolved}</p>`}`,
    { dialog, sub: mm.about.approvals },
  );
}

/** One request with everything it would write, however long; the same buttons when it still waits. */
export function approvalPage(ctx: ProjectContext, p: ProjectLink, id: number, panel?: ApprovalPanel): Html {
  const mm = M();
  const detail = getApproval(ctx, id);
  const a = detail.approval;
  const body =
    a.status === 'pending'
      ? decisionCard(ctx, p, [a], panel, true)
      : html`<div class="card flush"><ul class="list">${approvalItem(a, mandatoryRefs(ctx, [a]).has(a.ref), approvalBody(p, detail, true))}</ul></div><p>${pill(a.status)}</p>`;
  return projectPage(ctx, p, 'approvals', a.ref, body, { trail: [[mm.sub.approvals, page(p, 'approvals')], [a.ref, null]] });
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** The longest query the dashboard passes on; the search form also limits it. */
export const SEARCH_QUERY_MAX = 200;

/** Where a search hit lives in the dashboard. */
const hitHref = (p: ProjectLink, h: SearchHit): string => refHref(p, h.ref) ?? page(p, '');

/** The snippet with its [matched] words marked. It is escaped first, so only the marks are markup. */
function snippet(text: string): Html {
  return new Html(escapeHtml(text).replace(/\[([^[\]]{1,200})\]/g, '<mark>$1</mark>'));
}

export function searchPage(ctx: ProjectContext, p: ProjectLink, rawQuery: string): Html {
  const m = M();
  const query = rawQuery.trim().slice(0, SEARCH_QUERY_MAX);
  const show = (content: Html | string, sub?: string) => projectPage(ctx, p, 'search', m.search.title, content, { query, sub });
  if (query === '') return show(html`<p class="empty">${m.search.hint}</p>`);
  let hits: SearchHit[] = [];
  try {
    hits = search(ctx, { query, includeInactive: true, limit: 50 });
  } catch {
    hits = [];
  }
  if (hits.length === 0) return show(html`<div class="card"><p>${m.search.none(query)}</p><p class="small muted">${m.search.hint}</p></div>`);
  return show(
    html`<div class="card flush"><ul class="list">${hits.map(
      (h) => html`<li><a class="item link" href="${hitHref(p, h)}"><div class="item-body"><div class="item-top"><span class="ref">${h.ref}</span><span class="item-title">${h.title}</span></div>${h.snippet && h.snippet !== h.title ? html`<div class="item-sub">${snippet(h.snippet)}</div>` : ''}</div><span class="kind">${m.search.types[h.type] ?? h.type}</span>${pill(h.status)}</a></li>`,
    )}</ul></div>`,
    m.search.results(hits.length, query),
  );
}

export const notFound = (what: string): Html =>
  standalone(M().common.notFound, html`<p>${what}</p><p><a href="/">${M().common.allProjects}</a></p>`);
