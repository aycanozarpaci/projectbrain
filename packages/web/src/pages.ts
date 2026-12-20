import {
  agentActivity,
  checkClaudeRegistration,
  mcpRegistration,
  readAgentSetup,
  readClaudeConfig,
  getApproval,
  getContext,
  getSummary,
  getDecision,
  getTask,
  getTaskDetail,
  getPhase,
  getQuestion,
  phaseItems,
  importOrigins,
  untrackedPhaseFiles,
  listTasks,
  LANGUAGES,
  listApprovals,
  listDecisions,
  listEvents,
  listHandoffs,
  listMemory,
  listPhases,
  listQuestions,
  listRules,
  BOARD_MAX,
  BOARD_PAGE,
  taskBoard,
  taskCreators,
  nextWork,
  runDoctor,
  samePath,
  SAVINGS_FILE_CAP_BYTES,
  search,
  THEMES,
  tokenSavings,
  taskWorkers,
  type TaskWorker,
  type AgentActivity,
  type DatabaseInfo,
  STORAGE_TABLES,
  type Language,
  type LinkView,
  type ProjectContext,
  type ProjectSummary,
  type Theme,
  type TokenSavings,
} from '@projectbrain/core';
import { brandMark, brandOf } from './brands.js';
import {
  APPROVAL_STATUSES,
  LIFECYCLE_STATUSES,
  parseRef,
  TASK_STATUSES,
  type ApprovalView,
  type ContextSavings,
  type ImportView,
  type PhaseView,
  type QuestionView,
  type HandoffView,
  type LifecycleStatus,
  type MemoryView,
  type SearchHit,
  type TaskStatus,
  type TaskView,
} from '@projectbrain/shared';
import { escapeHtml, Html, html, join, notes } from './html.js';
import { LANGUAGE_NAMES, M, statusLabel } from './i18n.js';
import { icon, type IconName } from './icons.js';

/** A registered project as the dashboard shows it. */
export interface ProjectLink {
  uid: string;
  name: string;
  root: string;
  available: boolean;
  /** What to pass to `projectbrain -p`: the name when it is unique, otherwise a uid prefix. */
  cli: string;
  pending: number | null;
}

type Messages = ReturnType<typeof M>;

/** The pages of a project, in the order of the project menu. */
export type PageKey = '' | 'approvals' | 'tasks' | 'phases' | 'decisions' | 'rules' | 'memory' | 'questions' | 'notes' | 'journal' | 'savings' | 'health';

interface NavItem {
  key: PageKey;
  icon: IconName;
  label: (m: Messages) => string;
  /** A number shown next to the item; `attn` marks it as something that waits for the person. */
  count?: (s: ProjectSummary) => { n: number; attn: boolean };
}

/** One flat project menu in a few groups, like the project sidebar of an issue tracker. */
const NAV: ReadonlyArray<{ label: ((m: Messages) => string) | null; items: NavItem[] }> = [
  {
    label: null,
    items: [
      { key: '', icon: 'layout-dashboard', label: (m) => m.tabs.overview },
      { key: 'approvals', icon: 'inbox', label: (m) => m.sub.approvals, count: (s) => ({ n: s.approvals.pending, attn: true }) },
      {
        key: 'tasks',
        icon: 'square-kanban',
        label: (m) => m.tabs.tasks,
        count: (s) => ({ n: TASK_STATUSES.filter((x) => x !== 'done').reduce((n, x) => n + s.tasks[x], 0), attn: false }),
      },
      { key: 'phases', icon: 'layers', label: (m) => m.sub.phases },
    ],
  },
  {
    label: (m) => m.nav.knowledge,
    items: [
      { key: 'decisions', icon: 'scale', label: (m) => m.sub.decisions },
      { key: 'rules', icon: 'shield-check', label: (m) => m.sub.rules },
      { key: 'memory', icon: 'database', label: (m) => m.sub.memory },
      { key: 'questions', icon: 'circle-question-mark', label: (m) => m.sub.questions, count: (s) => ({ n: s.questions.open, attn: s.questions.blocking > 0 }) },
    ],
  },
  {
    label: (m) => m.tabs.activity,
    items: [
      { key: 'notes', icon: 'message-square-text', label: (m) => m.sub.notes },
      { key: 'journal', icon: 'scroll-text', label: (m) => m.sub.journal },
    ],
  },
  {
    label: (m) => m.nav.system,
    items: [
      { key: 'savings', icon: 'gauge', label: (m) => m.nav.savings },
      { key: 'health', icon: 'heart-pulse', label: (m) => m.nav.health },
    ],
  },
];

const INSTRUCTION_FILE_KEY = 'agents.instructions@';
const THEME_ICON: Record<Theme, IconName> = { auto: 'monitor', light: 'sun', dark: 'moon' };
/** Each board column's icon, drawn in the column's colour. */
const STATUS_ICON: Record<string, IconName> = { backlog: 'circle-dashed', ready: 'circle', in_progress: 'loader', in_review: 'eye', done: 'circle-check', blocked: 'ban' };
const statusIcon = (status: string) => html`<span class="col-icon ${status}" aria-hidden="true">${icon(STATUS_ICON[status] ?? 'circle')}</span>`;
/** A heading with a leading icon. */
const titled = (name: IconName, text: string) => html`${icon(name)}<span>${text}</span>`;

/** Dates in the format of the interface language, whatever the machine's locale. */
export function when(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(M().locale.date, { dateStyle: 'medium', timeStyle: 'short' });
}

/** 12,345 (English) or 12.345 (Turkish). */
export const num = (n: number): string => n.toLocaleString(M().locale.number);

const pill = (status: string, label = statusLabel(status)) => html`<span class="pill ${status}">${label}</span>`;
const base = (p: ProjectLink) => `/p/${p.uid}`;
const page = (p: ProjectLink, key: string) => `${base(p)}${key ? `/${key}` : ''}`;
const taskHref = (p: ProjectLink, ref: string) => `${base(p)}/tasks/${ref}`;
/** A copyable command line. `rest` is plain text: the html template escapes it once. */
const cmd = (p: ProjectLink, rest: string) => {
  const project = /^[\w.-]+$/.test(p.cli) ? p.cli : `"${p.cli}"`;
  return `projectbrain -p ${project} ${rest}`;
};
/** Bar width class (w0..w100 in steps of 5) for `part` of `whole`. */
const width = (part: number, whole: number) => `w${whole <= 0 ? 0 : Math.min(100, Math.max(part > 0 ? 5 : 0, Math.round((part / whole) * 20) * 5))}`;
const agentName = (actor: string) => actor.replace(/^agent:/, '');

/** Avatar colours av0..av7 (the CSP forbids inline styles); stable for the same key. */
const AVATAR_COLORS = 8;
function colorIndex(key: string): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % AVATAR_COLORS;
}
/** A round badge with the first letter, like a chat list. */
function avatarOf(name: string, key: string, size = ''): Html {
  const letter = [...name.trim()][0]?.toLocaleUpperCase(M().lang) ?? '?';
  return html`<span class="av av${colorIndex(key)} ${size}" aria-hidden="true">${letter}</span>`;
}
const avatar = (p: ProjectLink, size = '') => avatarOf(p.name, p.uid, size);
/** Known agents (Claude, Codex, Cursor, Gemini, Copilot…) get their brand mark; others a letter. */
const agentAvatar = (actor: string, size = '') => {
  const brand = brandOf(agentName(actor));
  return brand ? brandMark(brand, size) : avatarOf(agentName(actor), actor, size);
};

/** "/settings?…&back=<path>": the settings links come back to the page they were opened from. */
export const settingsHref = (back: string, set: Record<string, string> = {}): string => {
  const q = new URLSearchParams({ ...set, back });
  return `/settings?${q.toString()}`;
};

// ---------------------------------------------------------------------------
// Shell: project rail, project menu, top bar
// ---------------------------------------------------------------------------

/** Approving in the browser; absent when the dashboard is read-only. */
export interface ApprovalPanel {
  /** False while approvals are on but this browser has not signed in. */
  signedIn: boolean;
  /** A single-use form token for these pending requests of this project, bound to the session. */
  challenge(p: ProjectLink, refs: string[]): string;
}

/** How often a live page refreshes itself (T-6). */
export const LIVE_SECONDS = 10;

/**
 * The page being rendered, set by the server for each request like the language: its path and
 * query, whether the person turned live refresh on (`?live=1`) and whether it is held because
 * the page shows a decision form or a dialog that a reload would throw away. Live refresh is a
 * choice of this browser (a cookie), so it stays on while the person moves between pages.
 */
interface View {
  path: string;
  live: boolean;
  held: boolean;
}
let view: View = { path: '/', live: false, held: false };
export function useView(next: View): void {
  view = next;
}

/**
 * Turns live refresh on or off for this browser and comes back to the current page; it stays on
 * from page to page like the language. A one-time result message is dropped.
 */
function liveHref(on: boolean): string {
  const u = new URL(view.path, 'http://x');
  for (const k of ['done', 'failed', 'live']) u.searchParams.delete(k);
  return settingsHref(`${u.pathname}${u.search}`, { live: on ? '1' : '0' });
}

/** The live toggle in the top bar: a plain link, so it needs no script. */
function liveToggle(): Html {
  const m = M().live;
  if (!view.live) return html`<a class="live" href="${liveHref(true)}" title="${m.turnOn(LIVE_SECONDS)}">${icon('refresh-cw')}<span>${m.label}</span></a>`;
  const label = view.held ? m.paused : m.label;
  return html`<a class="live ${view.held ? 'held' : 'on'}" href="${liveHref(false)}" title="${view.held ? m.held : m.turnOff(LIVE_SECONDS)}" aria-pressed="true"><span class="dot" aria-hidden="true"></span><span>${label}</span></a>`;
}

export interface LayoutOptions {
  footer?: string;
  /** Forced theme; 'auto' (the default) follows the system. */
  theme?: Theme;
  /** The path of the page, so the language switch can come back to it. */
  path?: string;
  /** A newer ProjectBrain was installed after this dashboard started. */
  updated?: boolean;
}

/**
 * The page frame: a dark rail with every project (like the folder bar of a chat app), then the
 * body. Project pages put their own menu in the body (`projectPage`); other pages use `standalone`.
 */
export function layout(title: string, projects: ProjectLink[], current: string | null, body: Html, opts: LayoutOptions = {}): Html {
  const m = M();
  const path = opts.path ?? '/';
  const items = projects.map((p) => {
    const here = p.uid === current;
    const label = p.pending ? `${p.name} (${p.pending} ${m.common.waitingForYou})` : p.name;
    return html`<li><a href="${base(p)}" class="${here ? 'current' : ''} ${p.available ? '' : 'missing'}" title="${p.name}" aria-label="${label}"${here ? html` aria-current="page"` : ''}>${avatar(p, 'rail')}${p.pending ? html`<span class="badge">${p.pending}</span>` : ''}</a></li>`;
  });
  const theme = opts.theme ?? 'auto';
  // One button that shows the theme it switches to. "Follow the system" is chosen in Settings;
  // in that mode both links are here and the stylesheet shows the one opposite to the system.
  const toTheme = (t: 'light' | 'dark', cls = '') => {
    const label = t === 'dark' ? m.settings.toDark : m.settings.toLight;
    return html`<a class="theme-toggle ${cls}" href="${settingsHref(path, { theme: t })}" title="${label}" aria-label="${label}">${icon(t === 'dark' ? 'moon' : 'sun')}</a>`;
  };
  const themeButton = theme === 'light' ? toTheme('dark') : theme === 'dark' ? toTheme('light') : html`${toTheme('dark', 'sys-light')}${toTheme('light', 'sys-dark')}`;
  return html`<!doctype html>
<html lang="${m.lang}" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${view.live && !view.held ? html`<meta http-equiv="refresh" content="${LIVE_SECONDS}">` : ''}<title>${title} · ProjectBrain</title><link rel="preload" href="/fonts/400.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/fonts/600.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/style.css"></head>
<body><div class="app">
<nav class="rail" aria-label="${m.common.projects}">
<a class="logo ${current === null && path === '/' ? 'current' : ''}" href="/" title="${m.common.allProjects}" aria-label="ProjectBrain · ${m.common.allProjects}">${icon('brain')}</a>
<ul class="rail-list">${items.length ? items : ''}</ul>
<div class="rail-foot">
${themeButton}
<a class="setting" href="${settingsHref(path)}" title="${m.common.settings}" aria-label="${m.common.settings}">${icon('settings')}</a>
</div></nav>
<div class="frame">${opts.updated ? html`<div class="update-banner" role="status">${icon('refresh-cw')}<p><strong>${m.common.updatedTitle}</strong> ${m.common.updatedText}</p></div>` : ''}${body}
<footer class="note">${opts.footer ?? m.common.readOnlyFooter}</footer></div>
</div></body></html>`;
}

/** Breadcrumbs: [label, href] pairs, the last one is the current page. */
function crumbs(list: Array<[string, string | null]>): Html {
  const parts = list.map(([label, href], i) =>
    i === list.length - 1 || href === null ? html`<span aria-current="page">${label}</span>` : html`<a href="${href}">${label}</a>`,
  );
  return html`<nav class="crumbs" aria-label="breadcrumb">${join(parts, icon('chevron-right', 'sep').value)}</nav>`;
}

/** A page without a project menu: the project list, settings, errors. */
export function standalone(title: string, body: Html | string, sub?: string): Html {
  const home = title === M().common.projects;
  return html`<main class="content wide"><header class="topbar">${crumbs([[M().nav.projects, '/'], ...(home ? [] : ([[title, null]] as Array<[string, string | null]>))])}${home ? liveToggle() : ''}</header>
<div class="page"><div class="page-head"><div class="grow"><h1>${title}</h1>${sub ? html`<p class="sub">${sub}</p>` : ''}</div></div>
${body}</div></main>`;
}

interface ProjectPageOptions {
  /** Breadcrumbs after the project; default: the title. */
  trail?: Array<[string, string | null]>;
  query?: string;
  /** Next to the title, e.g. a status. */
  aside?: Html | string;
  sub?: Html | string;
  /** An alert dialog over the page; the page behind it is inert until it is closed. */
  dialog?: Html;
}

/** The foot of the project menu: what ProjectBrain gave this project's agents and what it provably saved. */
function savingsSpot(ctx: ProjectContext, p: ProjectLink): Html {
  const m = M().savings;
  const t = tokenSavings(ctx, { recent: 0 });
  return html`<a class="pnav-spot" href="${page(p, 'savings')}"><span class="spot-icon" aria-hidden="true">${icon('gauge')}</span><span class="spot-title">${m.title}</span>${
    t.deliveries > 0 ? html`<strong>~${num(t.deliveredTokens)}</strong><span class="spot-label">${m.spotUsed(t.deliveries, t.savedTokens > 0 ? num(t.savedTokens) : null)}</span>` : html`<span class="spot-label">${m.spotEmpty}</span>`
  }</a>`;
}

/** A project page: the project menu, the top bar with breadcrumbs and search, the title and the content. */
function projectPage(ctx: ProjectContext, p: ProjectLink, key: PageKey | 'search', title: string, content: Html | string, opts: ProjectPageOptions = {}): Html {
  const m = M();
  const s = getSummary(ctx);
  const groups = NAV.map(
    (g) => html`${g.label ? html`<p class="pnav-label">${g.label(m)}</p>` : ''}<ul>${g.items.map((it) => {
      const here = it.key === key;
      const c = it.count?.(s);
      return html`<li><a href="${page(p, it.key)}" class="${here ? 'current' : ''}"${here ? html` aria-current="page"` : ''}>${icon(it.icon)}<span class="label">${it.label(m)}</span>${c && c.n > 0 ? html`<span class="count ${c.attn ? 'attn' : ''}">${c.n}</span>` : ''}</a></li>`;
    })}</ul>`,
  );
  const trail = opts.trail ?? [[title, null]];
  const inert = opts.dialog ? html` inert` : '';
  // The project's agents next to the title, like the team row of an issue tracker.
  const team = agentActivity(ctx);
  const shownTeam = team.slice(0, 4);
  const crew = team.length
    ? html`<div class="crew" title="${team.map((a) => agentName(a.actor)).join(', ')}">${shownTeam.map((a) => agentAvatar(a.actor, 'sm'))}${team.length > shownTeam.length ? html`<span class="av sm more">+${team.length - shownTeam.length}</span>` : ''}</div>`
    : '';
  return html`<aside class="pnav" aria-label="${p.name}"${inert}>
<a class="pnav-head" href="${base(p)}">${avatar(p, 'md')}<span class="pnav-name"><strong>${p.name}</strong><span>${p.root}</span></span></a>
<nav class="pnav-list" aria-label="${p.name}">${groups}</nav>${savingsSpot(ctx, p)}</aside>
<main class="content"${inert}>
<header class="topbar">${crumbs([[m.nav.projects, '/'], [p.name, base(p)], ...trail])}
<form class="search" method="get" action="${page(p, 'search')}" role="search"><label class="field">${icon('search')}<input type="search" name="q" value="${opts.query ?? ''}" placeholder="${m.common.searchPlaceholder}" aria-label="${m.common.searchPlaceholder}" maxlength="200"></label><button>${m.common.search}</button></form>${liveToggle()}</header>
<div class="page"><div class="page-head"><div class="grow"><h1>${title}</h1>${opts.sub ? html`<p class="sub">${opts.sub}</p>` : ''}</div>${opts.aside ?? ''}${crew}</div>
${content}</div></main>${opts.dialog ?? ''}`;
}

/**
 * An alert dialog without scripts: the server renders it open over the page, and every way out
 * is a link or a form, so it works under the dashboard's no-script CSP.
 */
export function alertDialog(title: string, inner: Html, tone: 'danger' | 'warn' | 'info' = 'info'): Html {
  return html`<div class="scrim" aria-hidden="true"></div><dialog class="alert ${tone}" open role="alertdialog" aria-modal="true" aria-labelledby="alert-title" aria-describedby="alert-text"><h2 id="alert-title">${title}</h2>${inner}</dialog>`;
}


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

/** What the wizard reads on this machine: the CLI entry point and Claude Code's settings file. */
export interface ConnectEnv {
  /** For the exact `claude mcp add` line; without it the wizard shows `agents register`. */
  cliBin: string | null;
  claudeConfig: string;
  platform: string;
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
  const win = env.platform === 'win32';
  const fix = (path: string): string => {
    if (env.cliBin === null) return cmd(p, 'agents register --claude');
    const line = mcpRegistration('claude', env.cliBin, path)[1] ?? '';
    return win ? `cd /d ${path.replace(/\//g, '\\')}\n${line}` : `cd "${path}"\n${line}`;
  };
  const howTo = env.cliBin === null ? m.registerPrint : win ? m.registerWin : m.registerPosix;
  const rows: Html[] = [];
  const fixes: string[] = [];
  for (const e of r.entries) {
    const ok = e.registered && (e.serverRoot === null || samePath(e.serverRoot, ctx.root));
    const label = !e.registered ? m.pathMissing(e.path) : ok ? m.pathOk(e.path) : m.pathOther(e.path, e.serverRoot ?? '');
    rows.push(stateRow(ok, label, ok ? m.found : m.notYet));
    if (!ok) fixes.push(fix(e.path));
  }
  if (r.entries.length === 0 && !r.userScope) {
    rows.push(stateRow(false, m.noEntries, m.notYet));
    fixes.push(fix(ctx.root.replace(/\\/g, '/')));
  }
  const ready = r.userScope || (r.entries.length > 0 && fixes.length === 0);
  return {
    ready,
    body: html`<ul class="state">${rows}</ul>${r.userScope ? html`<p class="wizard-warn">${m.userScope}</p>` : ''}${
      fixes.length ? html`<p>${howTo}</p>${env.cliBin === null ? html`<pre>${fixes[0] ?? ''}</pre>` : fixes.map((x) => html`<pre>${x}</pre>`)}` : ''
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
    const writes = c.hook || c.codex || c.docs;
    const rows = [...(c.hook ? [stateRow(setup.hook, m.hookFile, setup.hook ? m.found : m.notYet)] : []), ...(c.codex ? [stateRow(setup.codex, m.codexFile, setup.codex ? m.found : m.notYet)] : [])];
    body = html`${writes ? html`<p>${m.installText}</p><pre>${cmd(p, installArgs(c))}</pre>` : html`<p>${m.installNothing}</p>`}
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
<div class="wizard-head"><h2 id="wizard-title">${icon('bot')}<span>${m.title}</span></h2><a class="wizard-close" href="${close}" aria-label="${m.close}" title="${m.close}">${icon('x')}</a></div>
<ol class="wsteps">${steps}</ol>
<h3>${title}</h3>${body}</dialog>`;
}

// ---------------------------------------------------------------------------
// Token savings
// ---------------------------------------------------------------------------

/** What a full context costs right now, measured without writing anything (sources are not re-hashed). */
export function savingsNow(ctx: ProjectContext): ContextSavings | null {
  try {
    return getContext(ctx, {}, { checkSources: false }).savings;
  } catch {
    return null;
  }
}

/** The current context right now and the files it provably stands in for. */
function nowLine(now: ContextSavings | null): Html | '' {
  if (now === null) return '';
  const m = M().savings;
  if (now.savedTokens <= 0) return html`<p class="small muted">${m.rightNowNoFiles(num(now.deliveredTokens))}</p>`;
  const shown = now.sourcePaths.slice(0, 6);
  const more = now.sourcePaths.length - shown.length;
  return html`<p class="small muted">${m.rightNow(num(now.deliveredTokens), num(now.savedTokens))} ${join(shown.map((f) => html`<code>${f}</code>`), ', ')}${more > 0 ? m.more(more) : ''}</p>`;
}

function savingsBox(p: ProjectLink, t: TokenSavings, now: ContextSavings | null, details: boolean): Html {
  const m = M().savings;
  const link = details ? html` <a href="${page(p, 'savings')}">${m.howLink}</a>` : '';
  const older = t.olderExcluded > 0 ? html`<p class="small muted">${m.olderExcluded(t.olderExcluded)}</p>` : '';
  if (t.deliveries === 0) {
    return html`<div class="card savings"><p>${m.notMeasured}${link}</p>${nowLine(now)}${older}</div>`;
  }
  return html`<div class="card savings">
<div class="ledger">
<div><span class="big cost">~${num(t.deliveredTokens)}</span><span>${m.cost(t.contexts, t.briefs)}</span></div>
<div><span class="big">${t.savedTokens > 0 ? `~${num(t.savedTokens)}` : '0'}</span><span>${t.savedTokens > 0 ? m.saved : m.noSavingsYet}</span></div>
</div>
<p class="small muted">${m.measured(when(t.lastAt!), when(t.since!))}${link}</p>${nowLine(now)}${older}</div>`;
}

export function savingsPage(ctx: ProjectContext, p: ProjectLink): Html {
  const m = M().savings;
  const t = tokenSavings(ctx, { recent: 30 });
  const now = savingsNow(ctx);
  const rows = t.recent.map(
    (r) => html`<tr><td>${when(r.createdAt)}</td><td>${r.kind === 'brief' ? m.briefRow : agentName(r.actor)}</td><td>${r.task ? html`<a href="${taskHref(p, r.task)}">${r.task}</a>` : '-'}</td><td class="num">${num(r.deliveredTokens)}</td><td class="num">${num(r.equivalentTokens)}</td><td class="num">${num(r.savedTokens)}</td><td class="num">${num(r.sourceFiles)}</td></tr>`,
  );
  return projectPage(
    ctx,
    p,
    'savings',
    m.title,
    html`${savingsBox(p, t, now, false)}
<h2>${m.howTitle}</h2>
<div class="card prose small">
<p>${m.howCost}</p>
<p>${m.howSaved(num(SAVINGS_FILE_CAP_BYTES / 1024))}</p>
<p>${m.howNotCounted}</p>
<p class="muted">${m.howEstimate}</p>
</div>
<h2>${m.latestTitle}</h2>
${rows.length ? html`<div class="scroll"><table><thead><tr><th>${m.when}</th><th>${m.agent}</th><th>${m.task}</th><th class="num">${m.givenCol}</th><th class="num">${m.withoutCol}</th><th class="num">${m.savedCol}</th><th class="num">${m.files}</th></tr></thead><tbody>${rows}</tbody></table></div>` : html`<p class="empty">${m.noneYet}</p>`}`,
  );
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export type ListedProject = ProjectLink & { summary: ProjectSummary | null; savings?: TokenSavings | null; lastAgent?: AgentActivity | null; error?: string };

/** All projects, listed like chats: who was active last, what waits for you. */
export function homePage(projects: ListedProject[]): Html {
  const m = M();
  if (projects.length === 0) return standalone(m.common.projects, html`<div class="card">${m.home.noneRegistered}</div>`);
  const rows = projects.map((p) => {
    const s = p.summary;
    const problem = !p.available ? m.home.missing : s === null ? m.home.cannotOpen(p.error ?? 'unknown error') : s.journal.ok ? '' : m.home.journalBroken;
    const waiting = s ? s.approvals.pending + s.questions.blocking : 0;
    // Only a provable saving is shown; a project whose agents saved nothing shows nothing here.
    const pct = p.savings && p.savings.savedTokens > 0 ? p.savings.savedPercent : null;
    const preview = p.lastAgent ? m.home.agentActive(agentName(p.lastAgent.actor), ago(p.lastAgent.lastActiveAt)) : s ? m.home.noAgentYet : '';
    const facts: Html[] = [];
    if (s) facts.push(html`<span><strong>${String(s.tasks.in_progress)}</strong> ${m.home.inProgress}</span>`);
    if (pct !== null) facts.push(html`<span><strong>${m.common.pct(pct)}</strong> ${m.home.tokensSaved}</span>`);
    return html`<li><a class="chat" href="${base(p)}">${avatar(p, 'lg')}<span class="chat-body">
<span class="chat-top"><strong class="chat-name">${p.name}</strong>${p.lastAgent ? html`<span class="time">${when(p.lastAgent.lastActiveAt)}</span>` : ''}</span>
<span class="chat-bottom"><span class="preview">${preview}</span>${waiting > 0 ? html`<span class="badge" title="${m.common.waitingForYou}">${waiting}</span>` : ''}</span>
<span class="chat-meta"><span class="path">${p.root}</span>${facts.length ? join(facts, ' ') : ''}${problem ? pill('error', problem) : ''}</span>
</span></a></li>`;
  });
  return standalone(m.common.projects, html`<ul class="chats">${rows}</ul>`, m.home.sub);
}

/** "5 minutes ago", "3 hours ago", "2 days ago", else the date. */
export function ago(iso: string, now = Date.now()): string {
  const m = M().ago;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return m.justNow;
  if (s < 3600) return m.minutes(Math.floor(s / 60));
  if (s < 86400) return m.hours(Math.floor(s / 3600));
  if (s < 7 * 86400) return m.days(Math.floor(s / 86400));
  return when(iso);
}

const actionLabel = (type: string | null) => (type === null ? '-' : (M().actions[type] ?? type.replace(/[._]/g, ' ')));

/** Agents as a contact list: avatar, name, last seen, what they did last. */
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

function agentsBox(p: ProjectLink, agents: AgentActivity[], now: Map<string, Html> = new Map()): Html {
  const m = M();
  if (agents.length === 0) {
    return html`<h2>${titled('bot', m.agents.title)}</h2><div class="card attn"><p><strong>${m.agents.noneTitle}</strong> ${m.agents.noneText}</p>
<p class="card-action"><a class="button primary" href="${base(p)}?connect=1">${icon('link')}<span>${m.connect.open}</span></a></p></div>`;
  }
  return html`<h2>${titled('bot', m.agents.title)}</h2><div class="card flush"><ul class="people">${agents.map(
    (a) => html`<li title="${a.client ?? ''}">${agentAvatar(a.actor)}<div class="person"><div class="person-top"><strong>${agentName(a.actor)}</strong><span class="seen">${m.people.lastSeen(ago(a.lastActiveAt))}</span></div>
${now.get(a.actor) ?? html`<div class="person-sub">${actionLabel(a.lastAction)}</div>`}
<div class="person-sub">${m.people.stats(num(a.sessions), num(a.contexts))}${a.savedTokens > 0 ? html` · ${m.people.saved(num(a.savedTokens))}` : ''}</div></div></li>`,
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

function approvalTop(a: ApprovalView, mandatory: boolean): Html {
  return html`<div class="item-top"><span class="ref">${a.ref}</span><span class="item-title">${a.summary}</span>${mandatory ? pill('mandatory', M().server.mandatory) : ''}</div><div class="item-sub">${agentName(a.requestedBy)} · ${ago(a.createdAt)}</div>`;
}

/** One row per request, like a message in an inbox. */
function approvalItem(a: ApprovalView, mandatory: boolean, more: Html | '' = ''): Html {
  return html`<li><div class="item">${agentAvatar(a.requestedBy, 'sm')}<div class="item-body">${approvalTop(a, mandatory)}</div></div>${more}</li>`;
}

/** The same row with a checkbox and one-click buttons, inside the decision form. */
function approvalPick(a: ApprovalView, mandatory: boolean, more: Html | '' = ''): Html {
  const m = M().server;
  const id = `pick-${a.ref}`;
  return html`<li><div class="item pick"><input type="checkbox" name="ref" value="${a.ref}" id="${id}" aria-label="${m.select(a.ref)}">
<label for="${id}" class="pick-body">${agentAvatar(a.requestedBy, 'sm')}<span class="item-body">${approvalTop(a, mandatory)}</span></label>
<span class="row-actions"><button class="yes" name="approve" value="${a.ref}">${m.approve}</button><button class="no" name="reject" value="${a.ref}">${m.reject}</button></span></div>${more}</li>`;
}

// -- phases ------------------------------------------------------------------

const PHASE_ICON: Record<PhaseView['status'], IconName> = { empty: 'circle', planned: 'circle-dashed', active: 'loader', waiting: 'clock', on_hold: 'ban', to_verify: 'eye', done: 'circle-check' };
/** The status colour each phase state borrows. */
const PHASE_TONE: Record<PhaseView['status'], TaskStatus> = { empty: 'backlog', planned: 'backlog', active: 'ready', waiting: 'in_progress', on_hold: 'backlog', to_verify: 'in_review', done: 'done' };
/** Open phases list what needs a person first. */
const PHASE_ORDER: Record<PhaseView['status'], number> = { waiting: 0, active: 1, to_verify: 2, on_hold: 3, planned: 4, empty: 5, done: 6 };
const phaseLabel = (status: string) => M().phases.state[status] ?? status;
const phaseState = (status: PhaseView['status']) => html`<span class="col-icon ${PHASE_TONE[status]}" aria-hidden="true">${icon(PHASE_ICON[status])}</span>`;
const phasePill = (status: PhaseView['status']) => pill(PHASE_TONE[status], phaseLabel(status));
const phaseHref = (p: ProjectLink, ref: string) => `${base(p)}/phases/${ref}`;
const phaseTotal = (ph: PhaseView) => Object.values(ph.tasks).reduce((a, b) => a + b, 0);

function phaseRow(p: ProjectLink, ph: PhaseView): Html {
  const m = M().phases;
  const total = phaseTotal(ph);
  return html`<li><a class="phase-row ${PHASE_TONE[ph.status]}" href="${phaseHref(p, ph.ref)}">${phaseState(ph.status)}<span class="phase-key">${ph.key ?? ph.ref}</span>
<span class="phase-main"><span class="phase-name">${ph.name}</span>${ph.stateNote && ph.status !== 'done' ? html`<span class="phase-note">${ph.stateNote}</span>` : ''}</span>
<span class="phase-side">${ph.sourceChanged ? html`<span class="pill stale" title="${m.sourceChangedHint}">${m.sourceChanged}</span>` : ''}${phasePill(ph.status)}${total
    ? html`<span class="phase-progress" title="${m.tasksDone(ph.tasks.done, total)}"><span class="track"><span class="bar with ${width(ph.tasks.done, total)}"></span></span><span class="small muted">${ph.tasks.done}/${total}</span></span>`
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

export function phasesPage(ctx: ProjectContext, p: ProjectLink): Html {
  const mm = M();
  const m = mm.phases;
  const list = listPhases(ctx);
  if (!list.length) {
    return projectPage(ctx, p, 'phases', mm.sub.phases, html`<p class="empty">${m.none}</p><div class="card"><h3>${m.howTitle}</h3><p>${m.how}</p></div>`);
  }
  const open = list.filter((ph) => ph.status !== 'done').sort((a, b) => PHASE_ORDER[a.status] - PHASE_ORDER[b.status] || a.position - b.position);
  const done = list.filter((ph) => ph.status === 'done');
  return projectPage(
    ctx,
    p,
    'phases',
    mm.sub.phases,
    html`${untrackedNotice(ctx, p, false)}${open.length ? html`<h2>${titled('clock', m.openTitle)}</h2><ul class="phase-list card flush">${open.map((ph) => phaseRow(p, ph))}</ul>` : html`<p class="empty">${m.allDone}</p>`}
${done.length ? html`<details class="phase-done"><summary><h2>${titled('circle-check', m.doneTitle(done.length))}</h2></summary><ul class="phase-list card flush">${done.map((ph) => phaseRow(p, ph))}</ul></details>` : ''}`,
    { sub: m.sub(open.length, done.length) },
  );
}

export function phasePage(ctx: ProjectContext, p: ProjectLink, id: number): Html {
  const mm = M();
  const m = mm.phases;
  const d = mm.detail;
  const ph = getPhase(ctx, id);
  const tasks = listTasks(ctx).filter((t) => t.phase === ph.ref);
  const openTasks = tasks.filter((t) => t.status !== 'done');
  const doneTasks = tasks.filter((t) => t.status === 'done');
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
  const total = tasks.length;
  const prop = (label: string, value: Html | string) => html`<dt>${label}</dt><dd>${value}</dd>`;
  const main = html`
${ph.stateNote && ph.status !== 'done' ? html`<div class="card attn"><strong>${m.waitsFor}:</strong> ${ph.stateNote}</div>` : ''}
${ph.sourceChanged ? html`<div class="card attn small">${m.sourceChangedHint}</div>` : ''}
${ph.description ? html`<h2>${titled('file-text', m.notes)}</h2><div class="card">${notes(ph.description)}</div>` : ''}
<h2>${titled('list-checks', m.tasks)}</h2>
${total
    ? html`<div class="card"><div class="progress"><div class="track"><div class="bar with ${width(doneTasks.length, total)}"></div></div><span class="small muted">${m.tasksDone(doneTasks.length, total)}</span></div>
<ul class="phase-tasks">${openTasks.map(taskLine)}${doneTasks.map(taskLine)}</ul></div>`
    : html`<p class="empty">${m.noTasks}</p>`}
${decisions.length ? html`<h2>${titled('scale', m.decisions)}</h2><div class="stack">${decisions.map(
      (x) => html`<article class="card entry" id="${x.ref}"><header class="entry-head"><a class="ref" href="${page(p, 'decisions')}#${x.ref}">${x.ref}</a><h3>${x.title}</h3>${pill(x.status)}</header><p>${x.decision}</p>${x.context ? html`<p class="small muted">${x.context}</p>` : ''}</article>`,
    )}</div>` : ''}
${questions.length ? html`<h2>${titled('circle-question-mark', m.questions)}</h2><div class="stack">${questions.map(
      (q) => html`<article class="card entry ${q.status === 'open' && q.blocking ? 'attn' : ''}" id="${q.ref}"><header class="entry-head"><a class="ref" href="${page(p, 'questions')}#${q.ref}">${q.ref}</a><h3>${questionText(q.text, ph.key)}</h3>${pill(q.status)}</header>
${q.answer ? html`<p><strong>${mm.questions.answer}</strong> ${q.answer}</p>` : html`<p class="hint">${mm.questions.answerCmd} <code>${cmd(p, `questions answer ${q.ref} "${mm.overview.yourAnswer}"`)}</code></p>`}</article>`,
    )}</div>` : ''}`;
  const side = html`<aside class="card details"><h2>${d.title}</h2><dl class="props">
${prop(d.status, phasePill(ph.status))}
${ph.key ? prop(m.key, ph.key) : ''}
${prop(m.tasks, total ? m.tasksDone(doneTasks.length, total) : m.noTasks)}
${ph.source ? prop(m.source, html`<code>${ph.source}</code>${ph.sourceChanged ? html`<br>${pill('stale', m.sourceChanged)}` : ''}`) : ''}
${prop(d.createdBy, agentName(ph.createdBy))}
${prop(d.created, when(ph.createdAt))}
${prop(d.updated, when(ph.updatedAt))}
</dl></aside>`;
  return projectPage(ctx, p, 'phases', ph.name, html`<div class="issue"><div class="issue-main">${main}</div>${side}</div>`, {
    trail: [[mm.sub.phases, page(p, 'phases')], [ph.key ?? ph.ref, null]],
  });
}

/** What an import package holds, folded under its approval row. */
function importPreview(v: ImportView): Html {
  const m = M().imports;
  const known = v.existing.phases + v.existing.tasks + v.existing.decisions + v.existing.questions;
  const cap = 80;
  const states = v.phases.slice(0, cap).map(
    (ph) => html`<li>${phaseState(ph.state === 'in_progress' ? 'active' : ph.state)}<span class="phase-key">${ph.key}</span><span class="phase-main"><span class="phase-name">${ph.name}</span>${ph.stateNote ? html`<span class="phase-note">${ph.stateNote}</span>` : ''}</span><span class="phase-side">${ph.existing ? html`<span class="pill note">${m.update}</span>` : ''}${phasePill(ph.state === 'in_progress' ? 'active' : ph.state)}${ph.tasks ? html`<span class="small muted">${ph.done}/${ph.tasks}</span>` : ''}</span></li>`,
  );
  return html`<details class="import-preview"><summary>${m.show}: ${m.contents(v.counts.phases, v.counts.tasks, v.counts.decisions, v.counts.questions)}</summary>
<p class="small muted">${m.files(v.sources.length)} ${known ? m.existing(known) : ''} ${m.effect}</p>
${v.phases.length ? html`<h4>${m.phases}</h4><ul class="phase-list compact">${states}</ul>${v.phases.length > cap ? html`<p class="small muted">${m.andMore(v.phases.length - cap)}</p>` : ''}` : ''}
${v.decisions.length ? html`<h4>${m.decisions}</h4><ul class="plain small">${v.decisions.slice(0, 40).map((x) => html`<li>${x.phase ? html`<span class="ref">${x.phase}</span> ` : ''}${x.title}</li>`)}</ul>${v.decisions.length > 40 ? html`<p class="small muted">${m.andMore(v.decisions.length - 40)}</p>` : ''}` : ''}
${v.questions.length ? html`<h4>${m.questions}</h4><ul class="plain small">${v.questions.slice(0, 40).map((x) => html`<li>${x.phase ? html`<span class="ref">${x.phase}</span> ` : ''}${x.text}${x.answered ? html` ${pill('answered', m.answered)}` : ''}</li>`)}</ul>${v.questions.length > 40 ? html`<p class="small muted">${m.andMore(v.questions.length - 40)}</p>` : ''}` : ''}
</details>`;
}

/** The phase summary on the overview: how far the plan is, and what the open phases wait for. */
function phasesBox(ctx: ProjectContext, p: ProjectLink): Html | '' {
  const list = listPhases(ctx);
  if (!list.length) return '';
  const m = M().phases;
  const done = list.filter((ph) => ph.status === 'done').length;
  const open = list.filter((ph) => ph.status !== 'done').sort((a, b) => PHASE_ORDER[a.status] - PHASE_ORDER[b.status] || a.position - b.position);
  const shown = open.slice(0, 6);
  return html`<section class="phases-box"><div class="section-head"><h2>${titled('layers', m.overviewTitle)}</h2><a href="${page(p, 'phases')}">${m.overviewAll}</a></div>
<div class="card"><div class="progress"><div class="track"><div class="bar with ${width(done, list.length)}"></div></div><span class="small muted">${m.overviewSummary(done, list.length)}</span></div>
${untrackedNotice(ctx, p, true)}
${shown.length ? html`<ul class="phase-list compact">${shown.map((ph) => phaseRow(p, ph))}</ul>${open.length > shown.length ? html`<a class="col-more" href="${page(p, 'phases')}">${M().overview.more(open.length - shown.length)}</a>` : ''}` : html`<p class="small muted">${m.allDone}</p>`}</div></section>`;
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
 * request, a selection or all of them at once. Otherwise a plain list with the terminal command.
 * `extra` rows (blocking questions) follow the requests.
 */
function decisionCard(ctx: ProjectContext, p: ProjectLink, pending: ApprovalView[], panel: ApprovalPanel | undefined, extra: Html[] = []): Html {
  const mandatory = mandatoryRefs(ctx, pending);
  const more = (a: ApprovalView): Html | '' => {
    if (a.targetType !== 'import') return '';
    const t = getApproval(ctx, parseRef(a.ref, 'approval').id).target;
    return 'counts' in t ? importPreview(t) : '';
  };
  if (pending.length === 0 || panel === undefined || !panel.signedIn) {
    return html`<div class="card flush attn"><ul class="list">${pending.map((a) => approvalItem(a, mandatory.has(a.ref), more(a)))}${extra}</ul>${reviewHint(p, pending, panel)}</div>`;
  }
  const m = M().server;
  // The first submit button is what Enter in the reason field presses: rejecting the selection
  // needs a reason anyway, so a stray Enter can never approve anything.
  return html`<div class="card flush attn"><form class="decide" method="post" action="${page(p, 'approvals')}">
<input type="hidden" name="challenge" value="${panel.challenge(p, pending.map((a) => a.ref))}">
<div class="decide-bar"><input class="reason" name="reason" maxlength="500" placeholder="${m.reason}" aria-label="${m.reason}"><button class="no" name="reject" value="selected">${m.rejectSelected}</button>
<span class="push"></span><button class="yes" name="approve" value="selected">${m.approveSelected}</button>${pending.length > 1 ? html`<button class="yes" name="approve" value="all">${m.approveAll(pending.length)}</button>` : ''}</div>
<ul class="list">${pending.map((a) => approvalPick(a, mandatory.has(a.ref), more(a)))}</ul></form>
${extra.length ? html`<ul class="list">${extra}</ul>` : ''}${reviewHint(p, pending, panel)}</div>`;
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
<form method="post" action="${page(p, 'approvals')}">${carried(challenge, refs)}<input type="hidden" name="confirmed" value="yes">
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

/** Something went wrong and nothing (or not everything) changed: say what, with one way out. */
export function errorDialog(p: ProjectLink, message: string): Html {
  const m = M().server;
  return alertDialog(m.errorTitle, html`<p id="alert-text">${message}</p><div class="alert-actions"><a class="button primary" href="${page(p, 'approvals')}" autofocus>${m.ok}</a></div>`, 'danger');
}

function taskItem(p: ProjectLink, t: TaskView, extra?: string): Html {
  return html`<li><a class="item link" href="${taskHref(p, t.ref)}"><span class="dot ${t.status}" aria-hidden="true"></span><div class="item-body"><div class="item-top"><span class="ref">${t.ref}</span><span class="item-title">${t.title}</span></div>${extra ? html`<div class="item-sub">${extra}</div>` : ''}</div>${pill(t.status)}</a></li>`;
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
      body: html`<p>${m.taskText}</p><pre>${cmd(p, M().tasks.newTitle)}</pre>`,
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
  return html`<section class="card start" aria-labelledby="start-title"><div class="start-head"><h2 id="start-title">${titled('list-checks', m.title)}</h2><span class="start-progress">${m.progress(done, steps.length)}</span></div>
<div class="meter" aria-hidden="true"><span class="fill w${Math.round((done / steps.length) * 20) * 5}"></span></div>
<ol class="steps">${steps.map(
    (x) => html`<li class="${x.done ? 'done' : 'open'}"><span class="step-mark" aria-hidden="true">${x.done ? icon('check') : ''}</span><div class="step-body"><strong>${x.title}</strong>${x.done ? html` <span class="muted">· ${m.done}</span>` : x.body}</div></li>`,
  )}</ol><p class="hint">${m.hide}</p></section>`;
}

export function overviewPage(ctx: ProjectContext, p: ProjectLink, panel?: ApprovalPanel, links: Array<LinkView & { href: string | null }> = [], dialog?: Html): Html {
  const mm = M();
  const m = mm.overview;
  const s = getSummary(ctx);
  const next = nextWork(ctx);
  const pending = listApprovals(ctx, ['pending']);
  const blocking = listQuestions(ctx).filter((q) => q.status === 'open' && q.blocking);
  const savings = tokenSavings(ctx, { recent: 0 });
  const now = savingsNow(ctx);
  const doctor = runDoctor(ctx, { checkSources: false, quickJournal: true });
  const agents = agentActivity(ctx);
  const waitingCount = pending.length + blocking.length;

  const questionRows = [
    ...blocking.map(
      (q) => html`<li><div class="item"><span class="glyph attn" aria-hidden="true">${icon('circle-question-mark')}</span><div class="item-body"><div class="item-top"><span class="ref">${q.ref}</span><strong class="item-title">${q.text}</strong></div><div class="item-sub">${m.blocking(q.task)} · ${agentName(q.createdBy)}</div>
<p class="hint">${m.answerInTerminal} <code>${cmd(p, `questions answer ${q.ref} "${m.yourAnswer}"`)}</code></p></div></div></li>`,
    ),
  ];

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
  const health = doctor.ok ? (doctor.warnings ? pill('warn', m.warnings(doctor.warnings)) : pill('ok', m.healthy)) : pill('error', m.errors(doctor.errors));

  return projectPage(
    ctx,
    p,
    '',
    mm.tabs.overview,
    html`${gettingStarted(p, s, agents, savings.deliveries, pending.length)}
${waitingCount ? html`<section class="attention"><div class="section-head"><h2>${titled('clock', m.waitingTitle)}</h2></div>${decisionCard(ctx, p, pending, panel, questionRows)}</section>` : ''}
<div class="cols"><div class="main-col">
<div class="section-head"><h2>${titled('square-kanban', m.nextWork)}</h2>${openTasks ? html`<a href="${page(p, 'tasks')}">${m.allOpen(openTasks)}</a>` : ''}</div>
${openTasks
    ? html`<div class="board work">${lanes}</div>`
    : html`<div class="idle"><span class="idle-icon" aria-hidden="true">${icon('sparkles')}</span><h3>${m.idleTitle}</h3><p>${m.idleText}</p><a class="button primary" href="${page(p, 'tasks')}">${icon('square-kanban')}${mm.tabs.tasks}</a></div>`}
${phasesBox(ctx, p)}
${activityFeed(ctx, p)}
</div><aside class="panel side-col" aria-label="${p.name}">
<section>${agentsBox(p, agents, nowOn(p, [...next.inProgress, ...next.inReview], workers))}</section>
<section><h2>${titled('gauge', mm.savings.title)}</h2>${savingsBox(p, savings, now, true)}</section>
${links.length
    ? html`<section><h2>${titled('link', m.linkedTitle)}</h2><p class="small muted">${m.linkedText}</p><ul class="plain">${links.map(
        (l) => html`<li>${l.href ? html`<a href="${l.href}">${l.name}</a>` : html`${l.name} ${pill('stale', m.linkNotFound)}`}</li>`,
      )}</ul></section>`
    : ''}
<section class="small"><h2>${titled('heart-pulse', m.health)}</h2><p>${health} <a href="${page(p, 'health')}">${mm.detail.title}</a></p><p class="muted">${m.stack}: ${stack.length ? stack.join(', ') : m.notDetected}</p><p class="muted">${m.lastCheck} ${when(s.lastCheckAt)}</p></section>
</aside></div>`,
    { dialog },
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
  const f = mm.overview.feed;
  const events = listEvents(ctx, { limit: 150 }).filter((e) => FEED_TYPES.has(e.type)).slice(0, 8);
  if (!events.length) return '';
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const taskTitle = (ref: string) => {
    try {
      return getTask(ctx, parseRef(ref, 'task').id).title;
    } catch {
      return '';
    }
  };
  const decisionTitle = (ref: string) => {
    try {
      return getDecision(ctx, parseRef(ref, 'decision').id).title;
    } catch {
      return '';
    }
  };
  const items = events.map((e) => {
    const pl = e.payload as Record<string, unknown>;
    const ref = str(pl['ref']);
    const link = (href: string, text: string) => html`<a class="ref-link" href="${href}">${text}</a>`;
    // [tone (a status class, for its colour), icon, sentence, the title of what it touched]
    let row: [string, IconName, Html, string];
    switch (e.type) {
      case 'task.created':
        row = ['ready', 'plus', f.taskCreated(link(taskHref(p, ref), ref)), taskTitle(ref)];
        break;
      case 'task.status_changed': {
        const to = str(pl['to']);
        row = [to, STATUS_ICON[to] ?? 'circle', f.taskMoved(link(taskHref(p, ref), ref), mm.column[to] ?? to), taskTitle(ref)];
        break;
      }
      case 'task.evidence_added': {
        const task = str(pl['task']);
        row = ['done', 'list-checks', f.evidence(link(taskHref(p, task), task)), taskTitle(task)];
        break;
      }
      case 'handoff.noted': {
        const task = str(pl['task']);
        row = ['backlog', 'message-square-text', f.handoff(task ? link(taskHref(p, task), task) : null), task ? taskTitle(task) : ''];
        break;
      }
      case 'decision.proposed':
        row = ['in_progress', 'scale', f.decisionProposed(link(page(p, 'decisions'), ref)), str(pl['title']) || decisionTitle(ref)];
        break;
      case 'decision.approved':
        row = ['done', 'scale', f.decisionApproved(link(page(p, 'decisions'), ref)), decisionTitle(ref)];
        break;
      case 'decision.rejected':
        row = ['blocked', 'scale', f.decisionRejected(link(page(p, 'decisions'), ref)), str(pl['reason'])];
        break;
      case 'rule.proposed':
        row = ['in_progress', 'shield-check', f.ruleProposed(link(page(p, 'rules'), ref)), ''];
        break;
      case 'rule.approved':
        row = ['done', 'shield-check', f.ruleApproved(link(page(p, 'rules'), ref)), ''];
        break;
      case 'rule.rejected':
        row = ['blocked', 'shield-check', f.ruleRejected(link(page(p, 'rules'), ref)), str(pl['reason'])];
        break;
      case 'import.applied':
        row = ['done', 'layers', f.imported(link(page(p, 'phases'), ref), str(pl['title'])), ''];
        break;
      default:
        row = ['in_progress', 'clock', f.memoryStale(link(page(p, 'memory'), ref), str(pl['source'])), ''];
    }
    const [tone, glyph, sentence, title] = row;
    const agent = e.actor.startsWith('agent:');
    const who = agent ? agentName(e.actor) : e.actor.includes(':') && !e.actor.startsWith('freshness') ? f.you : f.system;
    return html`<li class="tl"><span class="col-icon ${tone}" aria-hidden="true">${icon(glyph)}</span><div class="tl-body"><div class="tl-line">${agent ? agentAvatar(e.actor, 'xs') : ''}<strong>${who}</strong> <span>${sentence}</span></div>${title ? html`<div class="tl-title">${title}</div>` : ''}</div><span class="tl-when">${ago(e.createdAt)}</span></li>`;
  });
  return html`<section class="feed"><div class="section-head"><h2>${titled('activity', mm.overview.feedTitle)}</h2><a href="${page(p, 'journal')}">${mm.sub.journal}</a></div><ol class="timeline">${items}</ol></section>`;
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
  const pct = total ? Math.round((met / total) * 100) : 0;
  // The bar takes the lane's colour; the ref leads the tags like an issue key.
  const live = worker?.active === true;
  // Who is on it: the agent behind the latest step (pulsing while active), else who created it.
  const foot = worker
    ? html`<span class="task-foot${live ? ' on-it' : ''}" title="${live ? m.tasks.workingTitle(agentName(worker.actor)) : m.tasks.workedTitle(agentName(worker.actor), ago(worker.touchedAt))}">${agentAvatar(worker.actor, 'xs')}<span class="who">${agentName(worker.actor)}</span>${live ? html`<span class="working"><span class="pulse" aria-hidden="true"></span>${m.tasks.workingNow}</span>` : html`<span class="when">${icon('clock')}${ago(worker.touchedAt)}</span>`}</span>`
    : html`<span class="task-foot">${agentAvatar(t.createdBy, 'xs')}<span class="who">${agentName(t.createdBy)}</span><span class="when">${icon('clock')}${ago(t.updatedAt)}</span></span>`;
  return html`<a class="task${live ? ' on-it' : ''}"${id ? html` id="${id}"` : ''} href="${taskHref(p, t.ref)}"><span class="tags"><span class="tag key">${t.ref}</span>${labels}</span>
<span class="title">${t.title}</span>${t.description ? html`<span class="desc">${t.description}</span>` : ''}
${total ? html`<span class="task-progress" title="${m.tasks.progress(met, total)}"><span class="tp-top"><span>${m.tasks.progressLabel}</span><span class="tp-pct">${pct}%</span></span><span class="tp-track"><span class="tp-fill w${Math.round(pct / 5) * 5}"></span></span></span>` : ''}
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
    return projectPage(ctx, p, 'tasks', m.tabs.tasks, html`<div class="card"><p>${m.tasks.none}</p><pre>${cmd(p, m.tasks.newTitle)}</pre></div>`);
  }
  const column = (status: string) => m.column[status] ?? status;
  const option = (value: string, label: string, selected: boolean) => html`<option value="${value}"${selected ? html` selected` : ''}>${label}</option>`;
  const filters = html`<form class="board-filter" method="get" action="${page(p, 'tasks')}" role="search">
<label class="field">${icon('search')}<input type="search" name="q" value="${q.text}" placeholder="${m.tasks.filterText}" aria-label="${m.tasks.filterText}" maxlength="200"></label>
${phases.length ? html`<select name="phase" aria-label="${m.tasks.phase}">${option('', m.tasks.allPhases, !q.phase)}${phases.map((ph) => option(ph.ref, `${ph.ref} ${ph.name}`, ph.ref === q.phase))}</select>` : ''}
${creators.length > 1 ? html`<select name="by" aria-label="${m.tasks.agent}">${option('', m.tasks.allAgents, !q.by)}${creators.map((c) => option(c, agentName(c), c === q.by))}</select>` : ''}
<label class="toggle"><input type="checkbox" name="review" value="1"${q.review ? html` checked` : ''}> ${m.tasks.needsReview}</label>
<button>${m.tasks.filter}</button>${filtered ? html`<a class="clear" href="${page(p, 'tasks')}">${icon('x')}${m.tasks.clear}</a>` : ''}
</form>
${filtered ? html`<p class="board-result small muted" role="status">${m.tasks.matching(board.matching, board.all)}</p>` : ''}`;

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
  const phaseRows = phases.map(
    (ph) => html`<tr><td><span class="ref">${ph.ref}</span> ${ph.name}</td><td>${pill(ph.status)}</td><td>${TASK_STATUSES.map((st) => (ph.tasks[st] ? `${column(st)} ${ph.tasks[st]}` : '')).filter(Boolean).join(', ') || '-'}</td></tr>`,
  );
  const done = board.columns.find((c) => c.status === 'done');
  return projectPage(
    ctx,
    p,
    'tasks',
    m.tabs.tasks,
    html`${filters}<div class="board">${cols}</div>
${phases.length ? html`<h2>${titled('layers', m.tasks.phases)}</h2><div class="scroll"><table><thead><tr><th>${m.tasks.phase}</th><th>${m.tasks.status}</th><th>${m.tasks.tasks}</th></tr></thead><tbody>${phaseRows}</tbody></table></div>` : ''}`,
    { sub: m.tasks.sub(board.matching - (done?.total ?? 0), done?.total ?? 0) },
  );
}

/** Handoff notes as messages from the agents that wrote them. */
function messages(p: ProjectLink, notes: HandoffView[], showTask: boolean): Html {
  return html`<div class="messages">${notes.map(
    (n) => html`<article class="msg" id="${n.ref}">${agentAvatar(n.author)}<div class="bubble"><div class="msg-head"><strong class="who c${colorIndex(n.author)}">${agentName(n.author)}</strong>${showTask && n.task ? html`<a class="chip" href="${taskHref(p, n.task)}">${n.task}</a>` : ''}</div>
<div class="msg-text">${n.text}</div><div class="msg-time"><span class="ref">${n.ref}</span> · ${when(n.createdAt)}</div></div></article>`,
  )}</div>`;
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
    (e) => html`<tr><td class="ref">${e.ref}</td><td>${e.kind}</td><td>${e.summary}${e.details ? html`<pre>${e.details}</pre>` : ''}</td><td>${e.current ? m.roundN(e.round) : html`<span class="muted">${m.roundOld(e.round)}</span>`}</td><td>${agentName(e.createdBy)}<br><span class="muted">${when(e.createdAt)}</span></td></tr>`,
  );
  const link = (l: { ref: string; title: string; status: string }) => html`<li><a href="${taskHref(p, l.ref)}"><span class="ref">${l.ref}</span> ${l.title}</a> ${pill(l.status)}</li>`;
  const prop = (label: string, value: Html | string) => html`<dt>${label}</dt><dd>${value}</dd>`;
  const main = html`
${detail.pendingReview ? html`<div class="card attn">${m.waitingReview} <span class="ref">${detail.pendingReview}</span> <code>${cmd(p, `review show ${detail.pendingReview}`)}</code></div>` : ''}
${t.description ? html`<h2>${titled('file-text', d.description)}</h2><div class="card"><div class="text">${t.description}</div></div>` : ''}
<h2>${titled('list-checks', m.criteria)}</h2>
<div class="card">
${total ? html`<div class="progress"><div class="track"><div class="bar with ${width(met, total)}"></div></div><span class="small muted">${d.criteriaMet(met, total)}</span></div><ul class="checklist">${criteria}</ul>` : html`<p class="muted">${m.noCriteria}</p>`}
<p>${detail.gate.passed ? pill('ok', m.readyToFinish) : pill('warn', m.notFinished)}</p>
${detail.gate.passed ? '' : html`<ul class="plain small">${detail.gate.unmet.map((u) => html`<li>${u}</li>`)}</ul>`}
</div>
${evidence.length ? html`<h2>${titled('circle-check', m.evidence)}</h2><div class="scroll"><table><thead><tr><th>${m.ref}</th><th>${m.kind}</th><th>${m.summary}</th><th>${m.round}</th><th>${m.by}</th></tr></thead><tbody>${evidence}</tbody></table></div>` : ''}
${notes.length ? html`<h2>${titled('message-square-text', m.notes)}</h2>${messages(p, notes, false)}` : ''}`;
  const side = html`<aside class="card details"><h2>${d.title}</h2><dl class="props">
${prop(d.status, pill(t.status))}
${prop(d.phase, detail.phase ? `${detail.phase.ref} ${detail.phase.name}` : d.none)}
${prop(d.review, t.requiresReview ? d.reviewRequired : d.reviewNotRequired)}
${prop(d.createdBy, agentName(t.createdBy))}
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

export function approvalsPage(ctx: ProjectContext, p: ProjectLink, panel?: ApprovalPanel, flash?: Html, dialog?: Html): Html {
  const m = M();
  const all = listApprovals(ctx, [...APPROVAL_STATUSES]);
  const pending = all.filter((a) => a.status === 'pending');
  const rest = all.filter((a) => a.status !== 'pending').reverse();
  return projectPage(
    ctx,
    p,
    'approvals',
    m.sub.approvals,
    html`${flash ?? ''}
${pending.length ? html`<h2>${titled('clock', m.overview.waitingTitle)}</h2>${decisionCard(ctx, p, pending, panel)}` : html`<p class="empty">${m.approvals.nothing}</p>`}
<h2>${titled('activity', m.approvals.history)}</h2>
${rest.length ? html`<div class="scroll"><table><thead><tr><th>${m.approvals.ref}</th><th>${m.approvals.summary}</th><th>${m.approvals.status}</th><th>${m.approvals.resolved}</th></tr></thead><tbody>${rest.map(
      (a) => html`<tr><td class="ref">${a.ref}</td><td>${a.summary}${a.resolutionReason ? html`<br><span class="muted small">${a.resolutionReason}</span>` : ''}</td><td>${pill(a.status)}</td><td>${a.resolvedBy ?? '-'}<br><span class="muted small">${when(a.resolvedAt)}</span></td></tr>`,
    )}</tbody></table></div>` : html`<p class="empty">${m.approvals.noResolved}</p>`}`,
    { dialog },
  );
}

export function decisionsPage(ctx: ProjectContext, p: ProjectLink): Html {
  const mm = M();
  const m = mm.decisions;
  const list = listDecisions(ctx, 'all').reverse();
  return projectPage(
    ctx,
    p,
    'decisions',
    mm.sub.decisions,
    list.length
      ? html`<div class="stack">${list.map(
          (d) => html`<article class="card entry" id="${d.ref}"><header class="entry-head"><span class="ref">${d.ref}</span><h3>${d.title}</h3>${pill(d.status)}</header>
<p>${d.decision}</p>${d.context ? html`<p class="small"><strong>${m.context}</strong> ${d.context}</p>` : ''}${d.consequences ? html`<p class="small"><strong>${m.consequences}</strong> ${d.consequences}</p>` : ''}
<p class="entry-foot">${agentName(d.proposedBy)} · ${when(d.createdAt)}${d.supersedes ? m.replaces(d.supersedes) : ''}${d.supersededBy ? m.replacedBy(d.supersededBy) : ''}</p></article>`,
        )}</div>`
      : html`<p class="empty">${m.none}</p>`,
  );
}

export function rulesPage(ctx: ProjectContext, p: ProjectLink): Html {
  const mm = M();
  const m = mm.rules;
  const list = listRules(ctx, 'all');
  return projectPage(
    ctx,
    p,
    'rules',
    mm.sub.rules,
    list.length
      ? html`<div class="scroll"><table><thead><tr><th>${m.ref}</th><th>${m.rule}</th><th>${m.severity}</th><th>${m.status}</th></tr></thead><tbody>${list.map(
          (r) => html`<tr id="${r.ref}"><td class="ref">${r.ref}</td><td>${r.text}${r.scope ? html`<br><span class="muted small">${r.scope}</span>` : ''}</td><td>${r.severity === 'mandatory' ? pill('mandatory') : statusLabel(r.severity)}</td><td>${pill(r.status)}</td></tr>`,
        )}</tbody></table></div>`
      : html`<p class="empty">${m.none}</p>`,
  );
}

function memoryRow(m: MemoryView): Html {
  return html`<tr id="${m.ref}"><td class="ref">${m.ref}</td><td>${m.summary}<br><span class="muted small">${m.kind}${m.sources.length ? ` · ${m.sources.map((s) => s.path).join(', ')}` : ` · ${m.provenance}`}</span></td><td>${pill(m.status)}</td></tr>`;
}

export function memoryPage(ctx: ProjectContext, p: ProjectLink, filter: string | null): Html {
  const mm = M();
  const m = mm.memory;
  const statuses: readonly LifecycleStatus[] | 'all' =
    filter === 'all' ? 'all' : filter !== null && (LIFECYCLE_STATUSES as readonly string[]).includes(filter) ? [filter as LifecycleStatus] : ['proposed', 'active', 'stale'];
  const list = listMemory(ctx, statuses);
  // Agent instruction files are many and the agents read them anyway: fold them away.
  const instructions = list.filter((x) => (x.key ?? '').startsWith(INSTRUCTION_FILE_KEY));
  const rest = list.filter((x) => !(x.key ?? '').startsWith(INSTRUCTION_FILE_KEY));
  const options = [['current', m.current], ['stale', m.stale], ['proposed', m.proposed], ['all', m.all]] as const;
  const active = filter ?? 'current';
  const filters = html`<nav class="segmented" aria-label="${m.status}">${options.map(([o, label]) =>
    o === active ? html`<strong aria-current="true">${label}</strong>` : html`<a href="${page(p, 'memory')}${o === 'current' ? '' : `?status=${o}`}">${label}</a>`,
  )}</nav>`;
  return projectPage(
    ctx,
    p,
    'memory',
    mm.sub.memory,
    html`${rest.length ? html`<div class="scroll"><table><thead><tr><th>${m.ref}</th><th>${m.entry}</th><th>${m.status}</th></tr></thead><tbody>${rest.map(memoryRow)}</tbody></table></div>` : html`<p class="empty">${m.none}</p>`}
${instructions.length
    ? html`<details class="card"><summary>${m.instructions(instructions.length)}</summary>
<div class="scroll"><table><tbody>${instructions.map(memoryRow)}</tbody></table></div></details>`
    : ''}`,
    { aside: filters },
  );
}

/** A question without the "F44: " prefix an import puts in front, when it is shown under its phase. */
const questionText = (text: string, phaseKey: string | null) => (phaseKey && text.startsWith(`${phaseKey}: `) ? text.slice(phaseKey.length + 2) : text);

/** An answered question as one line; the answer opens under it. */
function answeredRow(q: QuestionView, phaseKey: string | null): Html {
  const m = M().questions;
  const fromPlan = (q.answeredBy ?? '').startsWith('import:');
  return html`<li id="${q.ref}"><details class="qa"><summary><span class="ref">${q.ref}</span><span class="qa-text">${questionText(q.text, phaseKey)}</span>${q.status === 'closed' ? pill('backlog', m.closed) : ''}</summary>
<div class="qa-answer">${q.answer ? html`<div class="text">${q.answer}</div>` : ''}<p class="small muted">${fromPlan ? m.fromPlan : m.by(agentName(q.answeredBy ?? '?'), when(q.updatedAt))}</p></div></details></li>`;
}

/** An open question: the text, its phase, and whether it blocks work. */
function openRow(p: ProjectLink, q: QuestionView, phase: { key: string; ref: string; name: string } | undefined): Html {
  return html`<li id="${q.ref}"><div class="q-open${q.blocking ? ' blocking' : ''}"><span class="glyph${q.blocking ? ' attn' : ''}" aria-hidden="true">${icon('circle-question-mark')}</span>
<div class="q-body"><div class="q-text">${questionText(q.text, phase?.key ?? null)}</div>
<div class="q-meta"><span class="ref">${q.ref}</span>${phase ? html`<a class="chip" href="${phaseHref(p, phase.ref)}">${phase.key} · ${phase.name}</a>` : ''}${q.task ? html`<a class="chip" href="${taskHref(p, q.task)}">${q.task}</a>` : ''}${q.blocking ? pill('blocked', statusLabel('blocking')) : ''}</div></div></div></li>`;
}

export function questionsPage(ctx: ProjectContext, p: ProjectLink): Html {
  const mm = M();
  const m = mm.questions;
  const list = listQuestions(ctx, { includeClosed: true });
  if (!list.length) return projectPage(ctx, p, 'questions', mm.sub.questions, html`<p class="empty">${m.none}</p>`);

  const origins = importOrigins(ctx, 'question');
  const phases = listPhases(ctx);
  const byKey = new Map(phases.filter((ph) => ph.key !== null).map((ph) => [ph.key!, { key: ph.key!, ref: ph.ref, name: ph.name, position: ph.position }]));
  const phaseOf = (q: QuestionView) => {
    const key = origins.get(parseRef(q.ref, 'question').id)?.phase ?? null;
    return key === null ? undefined : byKey.get(key);
  };

  const open = list.filter((q) => q.status === 'open').sort((a, b) => Number(b.blocking) - Number(a.blocking));
  const answered = list.filter((q) => q.status !== 'open');
  // Answered questions grouped by phase, in plan order; questions without a phase last.
  const groups = new Map<string, { title: string; href: string | null; order: number; items: QuestionView[] }>();
  for (const q of answered.slice().reverse()) {
    const ph = phaseOf(q);
    const id = ph?.key ?? '';
    if (!groups.has(id)) groups.set(id, { title: ph ? `${ph.key} · ${ph.name}` : m.noPhase, href: ph ? phaseHref(p, ph.ref) : null, order: ph?.position ?? Number.MAX_SAFE_INTEGER, items: [] });
    groups.get(id)!.items.push(q);
  }
  const sorted = [...groups.entries()].sort((a, b) => a[1].order - b[1].order);
  const single = sorted.length === 1;

  const openPart = open.length
    ? html`<ul class="q-list card flush attn">${open.map((q) => openRow(p, q, phaseOf(q)))}</ul>
<p class="hint">${m.howToAnswer} <code>${cmd(p, `questions answer ${open[0]!.ref} "${m.yourAnswer}"`)}</code></p>`
    : html`<p class="empty">${m.noneOpen}</p>`;
  const answeredPart = answered.length
    ? html`<h2>${titled('circle-check', m.answeredTitle)}</h2><div class="q-groups">${sorted.map(
        ([key, g]) => html`<details class="q-group card flush"${single ? html` open` : ''}><summary><span class="q-group-title">${g.title}</span><span class="count">${g.items.length}</span></summary>
<ul class="q-list">${g.items.map((q) => answeredRow(q, key || null))}</ul>${g.href ? html`<a class="q-group-link small" href="${g.href}">${m.openPhase}</a>` : ''}</details>`,
      )}</div>`
    : '';
  return projectPage(ctx, p, 'questions', mm.sub.questions, html`<h2>${titled('clock', m.openTitle)}</h2>${openPart}${answeredPart}`, { sub: m.sub(open.length, answered.length) });
}

export function notesPage(ctx: ProjectContext, p: ProjectLink): Html {
  const m = M();
  // Oldest first, like a conversation.
  const list = listHandoffs(ctx, { limit: 200 }).slice().reverse();
  return projectPage(ctx, p, 'notes', m.sub.notes, list.length ? messages(p, list, true) : html`<p class="empty">${m.notes.none}</p>`);
}

export function journalPage(ctx: ProjectContext, p: ProjectLink): Html {
  const mm = M();
  const m = mm.journal;
  const s = getSummary(ctx);
  const events = listEvents(ctx, { limit: 100 });
  return projectPage(
    ctx,
    p,
    'journal',
    mm.sub.journal,
    html`<p class="small">${s.journal.ok ? html`${pill('ok', m.intact)} ${m.events(num(s.journal.events))}` : html`${pill('error', m.broken)} ${m.run} <code>${cmd(p, 'doctor')}</code>`}. ${m.newest(events.length)}</p>
<div class="scroll"><table><thead><tr><th>#</th><th>${m.event}</th><th>${m.by}</th><th>${m.when}</th></tr></thead><tbody>${events.map(
      (e) => html`<tr><td class="ref">${e.seq}</td><td>${e.type}<br><span class="muted small">${JSON.stringify(e.payload).slice(0, 160)}</span></td><td>${e.actor}</td><td class="small">${when(e.createdAt)}</td></tr>`,
    )}</tbody></table></div>`,
  );
}

export function healthPage(ctx: ProjectContext, p: ProjectLink): Html {
  const m = M().health;
  const r = runDoctor(ctx, { checkSources: false });
  return projectPage(
    ctx,
    p,
    'health',
    m.title,
    html`<p>${r.ok ? pill('ok', m.noErrors) : pill('error', m.errors(r.errors))} ${r.warnings ? pill('warn', m.warnings(r.warnings)) : ''}</p>
<p class="small muted">${m.note(cmd(p, 'doctor'))}</p>
<div class="scroll"><table><thead><tr><th>${m.check}</th><th>${m.result}</th><th>${m.details}</th></tr></thead><tbody>${r.checks.map(
      (c) => html`<tr><td>${c.name}</td><td>${pill(c.level)}</td><td>${c.message}${c.items.length ? html`<ul class="plain small">${c.items.slice(0, 30).map((i) => html`<li>${i}</li>`)}</ul>` : ''}</td></tr>`,
    )}</tbody></table></div>`,
  );
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** The longest query the dashboard passes on; the search form also limits it. */
export const SEARCH_QUERY_MAX = 200;

/** Where a search hit lives in the dashboard. */
function hitHref(p: ProjectLink, h: SearchHit): string {
  switch (h.type) {
    case 'task':
      return taskHref(p, h.ref);
    case 'decision':
      return `${page(p, 'decisions')}#${h.ref}`;
    case 'rule':
      return `${page(p, 'rules')}#${h.ref}`;
    case 'memory':
      return `${page(p, 'memory')}?status=all#${h.ref}`;
    case 'question':
      return `${page(p, 'questions')}#${h.ref}`;
    case 'handoff':
      return `${page(p, 'notes')}#${h.ref}`;
    default:
      return page(p, '');
  }
}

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

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** What Settings shows about the running dashboard and the data on this machine. */
export interface SystemInfo {
  url: string;
  approvals: boolean;
  pid: number;
  startedAt: string;
  node: string;
  version: string | null;
  home: string;
  registry: string;
  settingsFile: string;
  claudeConfig: string;
  projects: Array<{ name: string; uid: string; root: string; db: DatabaseInfo | null }>;
}

/** 12.3 MB, 840 KB. */
function bytes(n: number): string {
  const f = (x: number) => x.toLocaleString(M().locale.number, { maximumFractionDigits: 1 });
  if (n >= 1024 * 1024) return `${f(n / 1024 / 1024)} MB`;
  if (n >= 1024) return `${f(n / 1024)} KB`;
  return `${n} B`;
}

function systemSections(sys: SystemInfo): Html {
  const m = M().settings;
  const fact = (label: string, value: Html | string) => html`<dt>${label}</dt><dd>${value}</dd>`;
  const sqlite = sys.projects.find((x) => x.db)?.db?.sqliteVersion;
  const rows = sys.projects.map((x) => {
    const d = x.db;
    if (d === null) return html`<tr><td><strong>${x.name}</strong><div class="ref">${x.root}</div></td><td colspan="5" class="muted">${m.unavailable}</td></tr>`;
    const counts = STORAGE_TABLES.filter((t) => d.rows[t] > 0).map((t) => html`<span>${num(d.rows[t])} ${m.rows[t] ?? t}</span>`);
    return html`<tr><td><a href="/p/${x.uid}"><strong>${x.name}</strong></a><div class="ref" title="${d.file}">${x.root}</div></td>
<td class="num">${bytes(d.bytes)}<div class="ref">${d.journalMode}</div></td>
<td class="nowrap">${d.migrations === null ? '-' : m.migrations(d.migrations)}</td>
<td class="nowrap">${d.recordLanguage === null ? html`<span class="muted">${m.languageDefault}</span>` : html`${languageLabel(d.recordLanguage)} <span class="ref">${d.recordLanguage}</span>`}</td>
<td class="small">${counts.length ? html`<div class="counts">${counts}</div>` : '-'}</td>
<td class="small">${d.lastSession ? html`${agentName(d.lastSession.actor)}${d.lastSession.client ? html` <span class="muted">(${d.lastSession.client})</span>` : ''}<div class="muted">${ago(d.lastSession.at)}</div>` : html`<span class="muted">${m.noSession}</span>`}</td></tr>`;
  });
  return html`<div class="settings-grid">
<section><h2>${titled('activity', m.services)}</h2><div class="card">
<div class="svc"><span class="dot on" aria-hidden="true"></span><div><strong>${m.dashboardService}</strong><div class="small muted">${m.dashboardRunning(sys.url)}</div><div class="small muted">${sys.approvals ? m.modeApprovals : m.modeReadOnly}</div></div></div>
<div class="svc"><span class="dot" aria-hidden="true"></span><div><strong>${m.mcpService}</strong><div class="small muted">${m.mcpText}</div></div></div>
</div></section>
<section><h2>${titled('monitor', m.dashboard)}</h2><div class="card"><dl class="facts">
${fact(m.address, html`<code>${sys.url}</code>`)}${fact(m.mode, sys.approvals ? m.modeApprovals : m.modeReadOnly)}${fact(m.process, `PID ${sys.pid}`)}${fact(m.started, when(sys.startedAt))}
${fact(m.runtime, `Node.js ${sys.node}${sqlite ? ` · SQLite ${sqlite}` : ''}`)}${sys.version ? fact(m.version, `ProjectBrain ${sys.version}`) : ''}
</dl></div></section>
</div>
<h2>${titled('database', m.data)}</h2><div class="card"><dl class="facts">
${fact(m.home, html`<code>${sys.home}</code>`)}${fact(m.registry, html`<code>${sys.registry}</code>`)}${fact(m.settingsFile, html`<code>${sys.settingsFile}</code>`)}${fact(m.claudeConfig, html`<code>${sys.claudeConfig}</code>`)}
</dl></div>
<h2>${titled('layers', m.projects)}</h2>
<div class="scroll"><table><thead><tr><th>${m.colProject}</th><th class="num">${m.colDatabase}</th><th>${m.colSchema}</th><th>${m.colLanguage}</th><th>${m.colRows}</th><th>${m.colSession}</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="small muted">${m.languageHint}</p>`;
}

/** A language code's name in the dashboard language, e.g. "Türkçe" for tr. */
function languageLabel(code: string): string {
  try {
    return new Intl.DisplayNames([M().locale.number], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function settingsPage(current: { language: Language; theme: Theme }, back: string, system?: SystemInfo): Html {
  const m = M();
  const choice = (key: 'lang' | 'theme', value: string, label: string, selected: boolean, mark: Html | string = '') =>
    selected
      ? html`<li class="on">${mark}<strong>${label}</strong> <span class="muted small">(${m.settings.current})</span></li>`
      : html`<li>${mark}<a href="${settingsHref(back, { [key]: value, stay: '1' })}">${label}</a></li>`;
  return standalone(
    m.settings.title,
    html`<h2>${titled('sun', m.settings.appearance)}</h2>
<div class="settings-grid">
<div class="card"><h3>${titled('languages', m.settings.language)}</h3><ul class="choices">${LANGUAGES.map((l) => choice('lang', l, LANGUAGE_NAMES[l], l === current.language))}</ul></div>
<div class="card"><h3>${titled('monitor', m.settings.theme)}</h3><ul class="choices">${THEMES.map((t) => choice('theme', t, m.settings.themes[t] ?? t, t === current.theme, icon(THEME_ICON[t])))}</ul></div>
</div>
<p class="small muted">${m.settings.browserNote} ${m.settings.defaultNote}</p>
${system ? systemSections(system) : ''}
<p><a href="${back}">← ${m.settings.back}</a></p>`,
  );
}

export const notFound = (what: string): Html =>
  standalone(M().common.notFound, html`<p>${what}</p><p><a href="/">${M().common.allProjects}</a></p>`);

export { join };
