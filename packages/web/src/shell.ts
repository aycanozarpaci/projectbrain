import { agentActivity, getSummary, pageHandoffs, RELEASES_URL, savingsBreakdown, tokenSavings, UPDATE_COMMAND, type ProjectContext, type ProjectSummary, type Color, type Theme } from '@projectbrain/core';
import { TASK_STATUSES } from '@projectbrain/shared';
import { brandMark, brandOf } from './brands.js';
import { brainView, type Lobe, type LobeCounts } from './brain.js';
import { lastDays, sparkBars } from './charts.js';
import { Html, html, join } from './html.js';
import { M, statusLabel } from './i18n.js';
import { icon, type IconName } from './icons.js';

/** What every dashboard page is made of: the frame, the project menu, dialogs and small helpers. */

/** A registered project as the dashboard shows it. */
export interface ProjectLink {
  uid: string;
  /** What the pages call it: the name a person gave it, else the folder's. */
  name: string;
  /** The address of its icon; without one its first letter is shown. */
  icon?: string | null;
  root: string;
  available: boolean;
  /** What to pass to `projectbrain -p`: the name when it is unique, otherwise a uid prefix. */
  cli: string;
  pending: number | null;
}

export type Messages = ReturnType<typeof M>;

/** The pages of a project, in the order of the project menu. */
export type PageKey = '' | 'approvals' | 'tasks' | 'phases' | 'decisions' | 'rules' | 'memory' | 'questions' | 'notes' | 'journal' | 'savings' | 'health';

interface NavItem {
  key: PageKey;
  icon: IconName;
  label: (m: Messages) => string;
  /** A number shown next to the item; `attn` marks it as something that waits for the person. */
  count?: (s: ProjectSummary) => { n: number; attn: boolean };
}

/** A long path as its last two folders, which tell projects apart; the title has all of it. */
export const shortPath = (path: string): string => {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 3 ? `…${path.includes('\\') ? '\\' : '/'}${parts.slice(-2).join(path.includes('\\') ? '\\' : '/')}` : path;
};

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

/** The part of the brain each page belongs to: it sets the page's colour and what shines in its header. */
export const LOBE_OF: Record<PageKey, Lobe | 'all'> = {
  '': 'all', approvals: 'waiting', questions: 'waiting', tasks: 'tasks', phases: 'tasks', decisions: 'decisions', rules: 'rules', memory: 'memory', notes: 'notes', journal: 'notes', savings: 'all', health: 'all',
};

/** The project's records as the brain shows them. Old decisions, rules and entries are left out. */
export function lobeCounts(ctx: ProjectContext, s: ProjectSummary): LobeCounts {
  return {
    decisions: s.decisions.active,
    rules: s.rules.active,
    memory: s.memory.active + s.memory.stale,
    tasks: TASK_STATUSES.reduce((n, x) => n + s.tasks[x], 0),
    notes: pageHandoffs(ctx, {}, { limit: 1 }).all,
    waiting: s.approvals.pending + s.questions.open,
  };
}

export const THEME_ICON: Record<Theme, IconName> = { auto: 'monitor', light: 'sun', dark: 'moon' };
/** Each board column's icon, drawn in the column's colour. */
export const STATUS_ICON: Record<string, IconName> = { backlog: 'circle-dashed', ready: 'circle', in_progress: 'loader', in_review: 'eye', done: 'circle-check', blocked: 'ban' };
export const statusIcon = (status: string) => html`<span class="col-icon ${status}" aria-hidden="true">${icon(STATUS_ICON[status] ?? 'circle')}</span>`;

/** Dates in the format of the interface language, whatever the machine's locale. */
export function when(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(M().locale.date, { dateStyle: 'medium', timeStyle: 'short' });
}

/** 12,345 (English) or 12.345 (Turkish). */
export const num = (n: number): string => n.toLocaleString(M().locale.number);

export const pill = (status: string, label = statusLabel(status)) => html`<span class="pill ${status}">${label}</span>`;
export const base = (p: ProjectLink) => `/p/${p.uid}`;
export const page = (p: ProjectLink, key: string) => `${base(p)}${key ? `/${key}` : ''}`;
export const taskHref = (p: ProjectLink, ref: string) => `${base(p)}/tasks/${ref}`;
/** A copyable command line. `rest` is plain text: the html template escapes it once. */
export const cmd = (p: ProjectLink, rest: string) => {
  const project = /^[\w.-]+$/.test(p.cli) ? p.cli : `"${p.cli}"`;
  return `projectbrain -p ${project} ${rest}`;
};
/** Bar width class (w0..w100 in steps of 5) for `part` of `whole`. */
export const width = (part: number, whole: number) => `w${whole <= 0 ? 0 : Math.min(100, Math.max(part > 0 ? 5 : 0, Math.round((part / whole) * 20) * 5))}`;
export const agentName = (actor: string) => actor.replace(/^agent:/, '');

/** Avatar colours av0..av7 (the CSP forbids inline styles); stable for the same key. */
const AVATAR_COLORS = 8;
export function colorIndex(key: string): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % AVATAR_COLORS;
}
/** A round badge with the first letter, like a chat list. */
export function avatarOf(name: string, key: string, size = ''): Html {
  const letter = [...name.trim()][0]?.toLocaleUpperCase(M().lang) ?? '?';
  return html`<span class="av av${colorIndex(key)} ${size}" aria-hidden="true">${letter}</span>`;
}
export const avatar = (p: Pick<ProjectLink, 'uid' | 'name' | 'icon'>, size = '') =>
  p.icon ? html`<span class="av pic ${size}" aria-hidden="true"><img src="${p.icon}" alt=""></span>` : avatarOf(p.name, p.uid, size);
/** Known agents (Claude, Codex, Cursor, Gemini, Copilot…) get their brand mark; others a letter. */
export const agentAvatar = (actor: string, size = '') => {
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

/**
 * The requests a form shows, each with the approvalDigest of what it shows; null for a request
 * that is cut short there, which can be rejected from that form but not approved.
 */
export type ShownRequests = Map<string, string | null>;

/** Approving in the browser; absent when the dashboard is read-only. */
export interface ApprovalPanel {
  /** False while approvals are on but this browser has not signed in. */
  signedIn: boolean;
  /** A single-use form token for these requests or questions of this project, bound to the session. */
  challenge(p: ProjectLink, shown: ShownRequests): string;
}

/** How often a live page reloads in a browser that runs no scripts. */
const LIVE_SECONDS = 10;

/**
 * The page being rendered, set by the server for each request like the language: its path and
 * query, whether the person turned live refresh on (`?live=1`) and whether it is held because
 * the page shows a decision form or a dialog that an update would throw away. Live refresh is a
 * choice of this browser (a cookie), so it stays on while the person moves between pages.
 */
export interface View {
  path: string;
  live: boolean;
  held: boolean;
  /** The texts under waiting requests start folded (a choice of this browser). */
  folded: boolean;
  /** Where the page goes by itself after two seconds: an answer just sent looks whether an agent read it. */
  next: string | null;
  /** Lets the live script run in this response, and only it. */
  nonce: string;
  /** Which run of the dashboard made the page; a live page loads anew after a restart. */
  run: string;
}
export let view: View = { path: '/', live: false, held: false, folded: false, next: null, nonce: '', run: '' };
export function useView(next: Partial<View>): void {
  view = { path: '/', live: false, held: false, folded: false, next: null, nonce: '', run: '', ...next };
}
/** Whether the page being rendered carries the live script: never one with a form that decides something. */
export const scripted = (): boolean => view.live && !view.held && view.next === null && view.nonce !== '';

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
  if (!view.live) return html`<a class="live" href="${liveHref(true)}" title="${m.turnOn}">${icon('refresh-cw')}<span>${m.label}</span></a>`;
  const label = view.held ? m.paused : m.label;
  return html`<a class="live ${view.held ? 'held' : 'on'}" href="${liveHref(false)}" title="${view.held ? m.held : m.turnOff}" aria-pressed="true"><span class="dot" aria-hidden="true"></span><span>${label}</span></a>`;
}

export interface LayoutOptions {
  footer?: string;
  /** Forced theme; 'auto' (the default) follows the system. */
  theme?: Theme;
  /** The color of the dark plates; the stylesheet's own (pine) when left out. */
  color?: Color;
  /** The path of the page, so the language switch can come back to it. */
  path?: string;
  /** A newer ProjectBrain was installed after this dashboard started. */
  updated?: boolean;
  /** A short message over the page: a new version, or the question whether to look for them. */
  notice?: Html | undefined;
}

/** Yes or no to asking npm for new versions; `back` is where the answer leads. */
export function updatesForm(back: string, buttons: ReadonlyArray<{ value: 'on' | 'off'; label: string; main?: boolean }>): Html {
  return html`<form class="decide" method="post" action="/settings/updates"><input type="hidden" name="back" value="${back}"><span class="row-actions">${buttons.map((b) => html`<button class="${b.main ? 'yes' : 'no'}" name="updates" value="${b.value}">${b.label}</button>`)}</span></form>`;
}

/** Asked once, of a signed-in person: nothing goes over the network before the answer. */
export function updatesQuestion(back: string): Html {
  const m = M().updates;
  return html`<section class="update-banner consent" aria-label="${m.askTitle}">${icon('sparkles')}<div><p><strong>${m.askTitle}</strong></p><p>${m.askText}</p>${updatesForm(back, [{ value: 'on', label: m.yes, main: true }, { value: 'off', label: m.no }])}</div></section>`;
}

export function newVersion(newer: string, current: string, back: string): Html {
  const m = M().updates;
  return html`<section class="update-banner" role="status">${icon('sparkles')}<div><p><strong>${m.newTitle(newer)}</strong> ${m.newText(current)}</p><pre>${UPDATE_COMMAND}</pre><p class="update-links"><a href="${RELEASES_URL}" target="_blank" rel="noopener noreferrer">${m.whatsNew}</a><a href="${settingsHref(back, { skip: newer })}">${m.notNow}</a></p></div></section>`;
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
    return html`<li><a href="${base(p)}" class="${here ? 'current' : ''} ${p.available ? '' : 'missing'}" title="${p.name}" aria-label="${label}"${here ? html` aria-current="page"` : ''}>${avatar(p, 'rail')}${p.pending ? html`<span class="badge">${p.pending > 99 ? '99+' : p.pending}</span>` : ''}</a></li>`;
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
<html lang="${m.lang}" data-theme="${theme}"${scripted() ? html` data-run="${view.run}"` : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${view.next !== null ? html`<meta http-equiv="refresh" content="2;url=${view.next}">` : scripted() ? html`<noscript><meta http-equiv="refresh" content="${LIVE_SECONDS}"></noscript><script src="/live.js" nonce="${view.nonce}" defer></script>` : ''}<title>${title} · ProjectBrain</title><link rel="preload" href="/fonts/400.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/fonts/600.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/style.css${opts.color && opts.color !== 'pine' ? `?color=${opts.color}` : ''}"></head>
<body><div class="app">
<nav class="rail" aria-label="${m.common.projects}">
<a class="logo ${current === null && path === '/' ? 'current' : ''}" href="/" title="${m.common.allProjects}" aria-label="ProjectBrain · ${m.common.allProjects}">${icon('brain')}</a>
<ul class="rail-list">${items.length ? items : ''}</ul>
<div class="rail-foot">
${themeButton}
<a class="setting" href="${settingsHref(path)}" title="${m.common.settings}" aria-label="${m.common.settings}">${icon('settings')}</a>
</div></nav>
<div class="frame">${opts.updated ? html`<div class="update-banner" role="status">${icon('refresh-cw')}<p><strong>${m.common.updatedTitle}</strong> ${m.common.updatedText}</p></div>` : (opts.notice ?? '')}${body}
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
  const words = html`<div class="grow"><h1>${title}</h1>${sub ? html`<p class="sub">${sub}</p>` : ''}</div>`;
  return html`<main class="content wide"><header class="topbar">${crumbs([[M().nav.projects, '/'], ...(home ? [] : ([[title, null]] as Array<[string, string | null]>))])}${home ? liveToggle() : ''}</header>
<div class="page">${sub ? html`<header class="mast k-all">${words}<div class="mast-brain">${brainView('all')}</div></header>` : html`<div class="page-head">${words}</div>`}
${body}</div></main>`;
}

export interface ProjectPageOptions {
  /** Breadcrumbs after the project; default: the title. */
  trail?: Array<[string, string | null]>;
  query?: string;
  /** Takes the place of the page's header (the overview's opening). */
  hero?: Html;
  /** Next to the title, e.g. a status. */
  aside?: Html | string;
  sub?: Html | string;
  /** An alert dialog over the page; the page behind it is inert until it is closed. */
  dialog?: Html;
}

/** Tokens given per day as small bars; the token page has them with their axis and values. */
export function tokenBars(ctx: ProjectContext, days: number): Html {
  const given = new Map(savingsBreakdown(ctx, days).days.map((d) => [d.day, d.contextTokens + d.briefTokens + d.answerTokens]));
  return sparkBars(lastDays(days).map((d) => given.get(d) ?? 0));
}

/** The foot of the project menu: what ProjectBrain gave this project's agents, and the estimated saving. */
function savingsSpot(ctx: ProjectContext, p: ProjectLink): Html {
  const m = M().savings;
  const t = tokenSavings(ctx, { recent: 0 });
  return html`<a class="pnav-spot" href="${page(p, 'savings')}"><span>${m.title}</span>${
    t.deliveredTokens > 0 ? html`<strong>~${num(t.deliveredTokens)}</strong>${tokenBars(ctx, 21)}<span class="spot-label">${m.spotUsed(t.savedTokens > 0 ? num(t.savedTokens) : null)}</span>` : html`<span class="spot-label">${m.spotEmpty}</span>`
  }</a>`;
}

/** A project page: the project menu, the top bar with breadcrumbs and search, the title and the content. */
export function projectPage(ctx: ProjectContext, p: ProjectLink, key: PageKey | 'search', title: string, content: Html | string, opts: ProjectPageOptions = {}): Html {
  const m = M();
  const s = getSummary(ctx);
  const groups = NAV.map(
    (g) => html`${g.label ? html`<p class="pnav-label">${g.label(m)}</p>` : ''}<ul>${g.items.map((it) => {
      const here = it.key === key;
      const c = it.count?.(s);
      return html`<li><a href="${page(p, it.key)}" class="k-${LOBE_OF[it.key]}${here ? ' current' : ''}"${here ? html` aria-current="page"` : ''}><span class="nav-icon">${icon(it.icon)}</span><span class="label">${it.label(m)}</span>${c && c.n > 0 ? html`<span class="count ${c.attn ? 'attn' : ''}">${num(c.n)}</span>` : ''}</a></li>`;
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
  // A list page opens with its part of the brain; a single record keeps a plain header.
  const lobe = key === 'search' || opts.trail !== undefined ? null : LOBE_OF[key];
  const words = html`<div class="grow"><h1>${title}</h1>${opts.sub ? html`<p class="sub">${opts.sub}</p>` : ''}</div>${opts.aside ?? ''}${crew}`;
  const head =
    opts.hero ?? (lobe === null ? html`<div class="page-head">${words}</div>` : html`<header class="mast k-${lobe}">${words}<div class="mast-brain">${brainView(lobe)}</div></header>`);
  return html`<aside class="pnav" aria-label="${p.name}"${inert}>
<div class="pnav-plate"><div class="pnav-top"><a class="pnav-head" href="${base(p)}">${avatar(p, 'md')}<span class="pnav-name"><strong title="${p.name}">${p.name}</strong><span title="${p.root}">${shortPath(p.root)}</span></span></a><a class="pnav-edit" href="${base(p)}?look=name" title="${m.look.rename}" aria-label="${m.look.rename}">${icon('pencil')}</a></div>
<nav class="pnav-list" aria-label="${p.name}">${groups}</nav>${savingsSpot(ctx, p)}</div></aside>
<main class="content"${inert}>
<header class="topbar">${crumbs([[m.nav.projects, '/'], [p.name, base(p)], ...trail])}
<form class="search" method="get" action="${page(p, 'search')}" role="search"><label class="field">${icon('search')}<input type="search" name="q" value="${opts.query ?? ''}" placeholder="${m.common.searchPlaceholder}" aria-label="${m.common.searchPlaceholder}" maxlength="200"></label></form>${liveToggle()}</header>
<div class="page">${head}
${content}</div></main>${opts.dialog ?? ''}`;
}

/**
 * An alert dialog without scripts: the server renders it open over the page, and every way out
 * is a link or a form, so it works under the dashboard's no-script CSP.
 */
export function alertDialog(title: string, inner: Html, tone: 'danger' | 'warn' | 'info' = 'info'): Html {
  return html`<div class="scrim" aria-hidden="true"></div><dialog class="alert ${tone}" open role="alertdialog" aria-modal="true" aria-labelledby="alert-title" aria-describedby="alert-text"><h2 id="alert-title">${title}</h2>${inner}</dialog>`;
}

/** "12 minutes ago" within the last 24 hours; after that the date and time. */
export function ago(iso: string, now = Date.now()): string {
  const m = M().ago;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return m.justNow;
  if (s < 3600) return m.minutes(Math.floor(s / 60));
  if (s < 86400) return m.hours(Math.floor(s / 3600));
  return when(iso);
}

/** A moment as people read it (`ago`), with the exact date and time on hover. */
export const time = (iso: string | null | undefined): Html | string => (iso ? html`<time datetime="${iso}" title="${when(iso)}">${ago(iso)}</time>` : '-');

/** What an event type means in words, e.g. "recorded evidence". */
export const actionLabel = (type: string | null): string => (type === null ? '-' : (M().actions[type] ?? type.replace(/[._]/g, ' ')));

/** 12.3 MB, 840 KB. */
export function bytes(n: number): string {
  const f = (x: number) => x.toLocaleString(M().locale.number, { maximumFractionDigits: 1 });
  if (n >= 1024 * 1024) return `${f(n / 1024 / 1024)} MB`;
  if (n >= 1024) return `${f(n / 1024)} KB`;
  return `${n} B`;
}
