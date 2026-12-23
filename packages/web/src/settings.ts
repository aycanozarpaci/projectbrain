import { COLORS, LANGUAGES, STORAGE_TABLES, THEMES, type DatabaseInfo, type Language, type StorageTable, type Color, type Theme, type UpdateState, RELEASES_URL, UPDATE_COMMAND } from '@projectbrain/core';
import { splitBar } from './charts.js';
import { html, type Html } from './html.js';
import { LANGUAGE_NAMES, M } from './i18n.js';
import { icon, type IconName } from './icons.js';
import { agentAvatar, agentName, avatar, bytes, num, settingsHref, standalone, THEME_ICON, time, updatesForm, when } from './shell.js';

/** What Settings shows about the running dashboard and the data on this machine. */
export interface SystemInfo {
  url: string;
  approvals: boolean;
  pid: number;
  startedAt: string;
  node: string;
  version: string | null;
  /** The daily look for a new version; null when this dashboard cannot do it. */
  updates: UpdateState | null;
  /** This browser may change what belongs to the whole computer. */
  signedIn: boolean;
  home: string;
  registry: string;
  settingsFile: string;
  claudeConfig: string;
  /** Read only for the page that lists them: it opens every project's database. */
  projects: () => ProjectStorage[];
}

export interface ProjectStorage {
  name: string;
  uid: string;
  icon?: string | null;
  root: string;
  db: DatabaseInfo | null;
}

/** The pages of Settings, in the order of its menu. */
const SECTIONS = ['appearance', 'dashboard', 'agents', 'files', 'projects'] as const;
export type SettingsSection = (typeof SECTIONS)[number];
const SECTION_ICON: Record<SettingsSection, IconName> = { appearance: 'palette', dashboard: 'monitor', agents: 'plug', files: 'folder-open', projects: 'database' };
export const parseSection = (value: string | null): SettingsSection => ((SECTIONS as readonly string[]).includes(value ?? '') ? (value as SettingsSection) : 'appearance');

/** The colour of each record type in the storage bar; the text beside it carries the meaning. */
const ROW_TONE: Record<StorageTable, string> = { events: 'r1', tasks: 'r2', memory_entries: 'r3', decisions: 'r4', rules: 'r5', approval_requests: 'r6', context_deliveries: 'r7', handoff_notes: 'r8' };

/** A language code's name in the dashboard language, e.g. "Türkçe" for tr. */
function languageLabel(code: string): string {
  try {
    return new Intl.DisplayNames([M().locale.number], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

const row = (label: string, value: Html | string, note: string): Html => html`<div class="setting-row"><div><strong>${label}</strong><p>${note}</p></div><div class="setting-value">${value}</div></div>`;

function projectStorage(x: ProjectStorage): Html {
  const m = M().settings;
  const head = html`<header class="store-head">${avatar(x, 'md')}<div><h3><a href="/p/${x.uid}">${x.name}</a></h3><code title="${x.db?.file ?? x.root}">${x.db?.file ?? x.root}</code></div>${x.db ? html`<strong class="store-size">${bytes(x.db.bytes)}</strong>` : ''}</header>`;
  const d = x.db;
  if (d === null) return html`<article class="card store">${head}<p class="muted">${m.unavailable}</p></article>`;
  const shown = STORAGE_TABLES.filter((t) => d.rows[t] > 0);
  const total = shown.reduce((a, t) => a + d.rows[t], 0);
  return html`<article class="card store">${head}
<h4>${m.recordsTitle(num(total))}</h4>${splitBar(shown.map((t) => ({ label: m.rows[t] ?? t, value: d.rows[t], tone: ROW_TONE[t] })), true)}
<ul class="counts">${shown.map((t) => html`<li><span class="hue ${ROW_TONE[t]}" aria-hidden="true"></span><b>${num(d.rows[t])}</b> <span>${m.rows[t] ?? t}</span></li>`)}</ul>
<dl class="facts"><dt>${m.colLanguage}</dt><dd>${d.recordLanguage === null ? m.languageDefault : `${languageLabel(d.recordLanguage)} (${d.recordLanguage})`}</dd>
<dt>${m.colSession}</dt><dd>${d.lastSession ? html`<span class="by">${agentAvatar(d.lastSession.actor, 'xs')}<span>${agentName(d.lastSession.actor)}, ${time(d.lastSession.at)}${d.lastSession.client ? html` <span class="muted">(${d.lastSession.client})</span>` : ''}</span></span>` : m.noSession}</dd>
<dt>${m.colSchema}</dt><dd>${d.migrations === null ? '-' : m.migrations(d.migrations)}</dd></dl></article>`;
}

/** Whether a newer version is out, and the choice to look for one. */
function updatesRow(sys: SystemInfo, back: string): Html | string {
  const u = sys.updates;
  if (u === null) return '';
  const m = M().updates;
  const here = settingsHref(back, { section: 'dashboard' });
  const state = u.allowed !== 'on' ? m.isOff : u.newer !== null ? m.newTitle(u.newer) : u.lookedAt === null ? m.notYet : u.answered ? m.newest : m.noAnswer;
  const note = html`${m.note}${u.allowed === 'on' && u.lookedAt !== null ? html` ${m.looked} ${time(u.lookedAt)}${M().common.stop}` : ''}`;
  const value = html`<strong>${state}</strong>${u.newer !== null ? html`<pre>${UPDATE_COMMAND}</pre><a href="${RELEASES_URL}" target="_blank" rel="noopener noreferrer">${m.whatsNew}</a>` : ''}${
    sys.signedIn ? updatesForm(here, [u.allowed === 'on' ? { value: 'off', label: m.turnOff } : { value: 'on', label: m.turnOn }]) : html`<p>${m.command(u.allowed === 'on' ? 'off' : 'on')}</p>`
  }`;
  return html`<div class="setting-row updates"><div><strong>${m.label}</strong><p>${note}</p></div><div class="setting-value">${value}</div></div>`;
}

function sectionBody(section: SettingsSection, current: { language: Language; theme: Theme; color: Color }, back: string, sys: SystemInfo): Html {
  const mm = M();
  const m = mm.settings;
  const choice = (key: 'lang' | 'theme' | 'color', value: string, label: string, selected: boolean, mark: Html | string = '') =>
    selected
      ? html`<li class="on">${mark}<strong>${label}</strong> <span class="muted small">(${m.current})</span></li>`
      : html`<li><a href="${settingsHref(back, { [key]: value, stay: '1' })}">${mark}<span>${label}</span></a></li>`;
  switch (section) {
    case 'appearance':
      return html`<div class="setting-block"><h2>${m.theme}</h2><p>${m.themeNote}</p><ul class="options three">${THEMES.map((t) => choice('theme', t, m.themes[t] ?? t, t === current.theme, html`<span class="swatch ${t}" aria-hidden="true"><i></i><i></i><i></i></span>${icon(THEME_ICON[t])}`))}</ul></div>
<div class="setting-block"><h2>${m.color}</h2><p>${m.colorNote}</p><ul class="options tones">${COLORS.map((c) => choice('color', c, m.colors[c] ?? c, c === current.color, html`<span class="tone tone-${c}" aria-hidden="true"></span>`))}</ul></div>
<div class="setting-block"><h2>${m.language}</h2><p>${m.languageNote}</p><ul class="options three">${LANGUAGES.map((l) => choice('lang', l, LANGUAGE_NAMES[l], l === current.language))}</ul></div>
<p class="hint">${m.browserNote} ${m.defaultNote}</p>`;
    case 'dashboard':
      return html`<div class="card setting-rows">${row(m.address, html`<code>${sys.url}</code>`, m.addressNote)}
${row(m.mode, sys.approvals ? m.modeApprovals : m.modeReadOnly, sys.approvals ? m.modeApprovalsNote : m.modeReadOnlyNote)}
${row(m.started, time(sys.startedAt), m.startedNote(when(sys.startedAt)))}
${row(m.process, `PID ${sys.pid}`, m.processNote)}
${row(m.runtime, `Node.js ${sys.node}`, m.runtimeNote)}
${sys.version ? row(m.version, `ProjectBrain ${sys.version}`, m.versionNote) : ''}
${updatesRow(sys, back)}</div>`;
    case 'agents':
      return html`<h2>${m.services}</h2><div class="card setting-rows">${row(m.dashboardService, html`<span class="pill ok">${m.running}</span>`, m.dashboardRunning(sys.url))}${row(m.mcpService, html`<span class="muted">${m.perSession}</span>`, m.mcpText)}</div>
<ol class="relay">${m.mcpSteps.map(([title, text]) => html`<li><strong>${title}</strong><p>${text}</p></li>`)}</ol>`;
    case 'files':
      return html`<div class="card setting-rows stacked">${row(m.home, html`<code>${sys.home}</code>`, m.homeNote)}${row(m.registry, html`<code>${sys.registry}</code>`, m.registryNote)}${row(m.settingsFile, html`<code>${sys.settingsFile}</code>`, m.settingsFileNote)}${row(m.claudeConfig, html`<code>${sys.claudeConfig}</code>`, m.claudeConfigNote)}</div>`;
    case 'projects': {
      const projects = sys.projects();
      return html`<div class="stores">${projects.map(projectStorage)}</div>
<h2>${m.recordsMean}</h2><dl class="glossary card">${STORAGE_TABLES.map((t) => html`<div><dt><span class="hue ${ROW_TONE[t]}" aria-hidden="true"></span>${m.rowNames[t] ?? t}</dt><dd>${m.rowMeans[t] ?? ''}</dd></div>`)}</dl>
<p class="hint">${m.languageHint}</p>`;
    }
  }
}

export function settingsPage(current: { language: Language; theme: Theme; color: Color }, back: string, system: SystemInfo, section: SettingsSection = 'appearance'): Html {
  const m = M().settings;
  const [title, text] = m.sections[section]!;
  const menu = SECTIONS.map((s) => {
    const here = s === section;
    return html`<li><a href="${settingsHref(back, s === 'appearance' ? {} : { section: s })}" class="${here ? 'current' : ''}"${here ? html` aria-current="page"` : ''}>${icon(SECTION_ICON[s])}<span>${m.sections[s]![0]}</span></a></li>`;
  });
  return standalone(
    m.title,
    html`<div class="settings"><nav class="settings-menu" aria-label="${m.title}"><ul>${menu}</ul>${back === '/' ? '' : html`<a class="settings-back" href="${back}">${icon('chevron-left')}<span>${m.back}</span></a>`}</nav>
<section class="settings-body"><header><h2>${title}</h2><p>${text}</p></header>${sectionBody(section, current, back, system)}</section></div>`,
  );
}
