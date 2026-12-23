import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  agentActivity,
  answerQuestion,
  answerReaders,
  claudeConfigFile,
  databaseInfo,
  registryPath,
  settingsPath,
  getApproval,
  getQuestion,
  getSummary,
  languageFromAcceptHeader,
  LANGUAGES,
  listLinks,
  listRegisteredProjects,
  openProject,
  projectIcon,
  setProjectTitle,
  projectbrainHome,
  readSettingsOrDefaults,
  THEMES,
  COLORS,
  tokenSavings,
  updateSetting,
  type Language,
  type ProjectContext,
  type Theme,
  type Color,
  type UpdateWatch,
} from '@projectbrain/core';
import { isPbError, parseRef, PbError, type ApprovalView } from '@projectbrain/shared';
import { html, type Html } from './html.js';
import { M, useLanguage } from './i18n.js';
import {
  approvalPage,
  approvalsPage,
  errorDialog,
  mandatoryDialog,
  rejectDialog,
  decisionPage,
  decisionsPage,
  healthPage,
  homePage,
  journalPage,
  layout,
  memoryEntryPage,
  memoryPage,
  notePage,
  notesPage,
  notFound,
  overviewPage,
  phasePage,
  phasesPage,
  connectWizard,
  iconDialog,
  nameDialog,
  parseLook,
  parseConnect,
  parseSection,
  type ConnectEnv,
  cardBeside,
  openQuestions,
  questionDeck,
  questionPage,
  questionsPage,
  rulePage,
  rulesPage,
  savingsPage,
  searchPage,
  settingsPage,
  type SystemInfo,
  standalone,
  taskPage,
  tasksPage,
  parseBoardQuery,
  mandatoryRefs,
  type ApprovalPanel,
  type ListedProject,
  type ProjectLink,
  type ShownRequests,
  useView,
} from './pages.js';
import { liveChanges, LIVE_SCRIPT } from './live.js';
import { lobeCounts, newVersion, scripted, updatesQuestion, view } from './shell.js';
import { styleIn } from './colors.js';
import { STYLE } from './style.js';
import { fontFile } from './fonts.js';

export const DEFAULT_UI_PORT = 7999;
export const UI_HOST = '127.0.0.1';
/** Who the journal names for an answer given on the questions page: the person at this dashboard. */
const UI_ACTOR = 'ui:user';

/**
 * Approving in the browser. The web package cannot approve anything by itself: the CLI passes
 * these functions only when a person started `projectbrain ui --allow-approvals` in an
 * interactive terminal, and the sign-in token is shown only in that terminal.
 */
export interface UiApprovals {
  /** One-time token for /session/<token>; it sets the session cookie. */
  signInToken: string;
  /** `shown` is the approvalDigest of what the page showed; anything else is refused. */
  approve(ctx: ProjectContext, approvalId: number, code: string, shown: string): ApprovalView;
  reject(ctx: ProjectContext, approvalId: number, reason: string, code: string): ApprovalView;
}

export interface UiOptions {
  /** 0 picks a free port (tests). */
  port?: number;
  /** Folder of the project registry; defaults to ~/.projectbrain. */
  home?: string;
  approvals?: UiApprovals;
  /** Claude Code's settings file, read by the connect wizard; defaults to ~/.claude.json. */
  claudeConfig?: string;
  /** The ProjectBrain version, shown in Settings. */
  version?: string;
  /** True once a newer ProjectBrain is on disk than the one this dashboard runs (see core watchCode). */
  outdated?: () => boolean;
  /** Asks npm for a newer version once the person allowed it; without it this server never uses the network. */
  updates?: UpdateWatch;
}

const BASE_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  // same-origin, not no-referrer: with no-referrer browsers send `Origin: null` on form posts,
  // which made every approval look cross-site. Other sites still get no referrer.
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

const POLICY = "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/**
 * A live page may also run the one script that carries this response's nonce, and that script may
 * read from the dashboard. Text from agents cannot know the nonce, so it still runs nothing.
 */
export const livePolicy = (nonce: string): string => `${POLICY}; script-src 'nonce-${nonce}'; connect-src 'self'`;

/**
 * No scripts at all, except on live pages (livePolicy). Forms may go only to the dashboard itself: the search form (GET) always,
 * approval forms (POST) only when approvals are on; without them the server refuses every POST.
 */
export function securityHeaders(_approvals: boolean): Record<string, string> {
  return {
    ...BASE_HEADERS,
    'Content-Security-Policy': POLICY,
  };
}

/** For a project's icon opened on its own: a file from the project folder, which may draw but do nothing else. */
const ICON_POLICY = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox";

/** The headers of a read-only dashboard (approvals off). */
export const SECURITY_HEADERS = securityHeaders(false);

/**
 * Only loopback names are accepted in the Host header, so a web page on another site cannot
 * reach the dashboard through DNS rebinding.
 */
export function allowedHost(host: string | undefined, port: number): boolean {
  if (host === undefined) return false;
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host.toLowerCase());
}

const SESSION_COOKIE = 'pb_session';
const LANG_COOKIE = 'pb_lang';
const THEME_COOKIE = 'pb_theme';
const COLOR_COOKIE = 'pb_color';
const LIVE_COOKIE = 'pb_live';
/** How often the page of an answer just sent looks, every two seconds, whether an agent has read it. */
const ANSWER_LOOKS = 10;
/** The texts under waiting requests start folded in this browser. */
const FOLD_COOKIE = 'pb_fold';
/** The new version whose notice this browser put away. */
const SKIP_COOKIE = 'pb_skip';
/** Plus the start of a project's uid: when this browser saw its overview, for "while you were away". */
const SEEN_COOKIE = 'pb_seen_';
/** Looking again within this time is still the same visit. */
const VISIT_GAP_MS = 30 * 60_000;

interface Preferences {
  language: Language;
  theme: Theme;
  color: Color;
  live: boolean;
  folded: boolean;
}

/**
 * A browser's visits to one project, kept in a cookie as "<end of the last visit>.<latest look>".
 * A look long after the latest one starts a new visit, and the one before it becomes the last.
 */
export function nextVisit(value: string | null, now: number): { since: string | null; cookie: string } {
  const m = /^(\d{1,15})\.(\d{1,15})$/.exec(value ?? '');
  let last = m ? Number(m[1]) : 0;
  const latest = m ? Number(m[2]) : 0;
  if (latest > 0 && latest <= now && now - latest > VISIT_GAP_MS) last = latest;
  return { since: last > 0 && last <= now ? new Date(last).toISOString() : null, cookie: `${last}.${now}` };
}
const PREF_MAX_AGE = 365 * 24 * 3600;
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const QUESTION_REF = /^Q-\d{1,9}$/;
/** As long as an answer may be, and how many unsent ones are kept. */
const MAX_DRAFT = 5000;
const MAX_DRAFTS = 200;
/** Room for the longest answer (5000 characters) as a form sends it: up to 9 bytes for one character. */
const MAX_BODY = 64 * 1024;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const secret = (bytes = 32) => randomBytes(bytes).toString('base64url');
function code(length = 6): string {
  const bytes = randomBytes(length);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

interface Challenge {
  session: string;
  uid: string;
  /** The pending requests the form showed; only these can be decided with it. */
  shown: ShownRequests;
  /** The form was the dialog that names the mandatory rules. Kept here, since a form field could claim it without the dialog. */
  rulesNamed: boolean;
  /** Passed to the trusted core as the confirmation; the person never types it. */
  code: string;
  expires: number;
}

function projectLinks(home: string): ProjectLink[] {
  const listed = listRegisteredProjects(home);
  const nameCount = new Map<string, number>();
  for (const p of listed) nameCount.set(p.name.toLowerCase(), (nameCount.get(p.name.toLowerCase()) ?? 0) + 1);
  return listed
    .map((p) => {
      const found = p.available ? projectIcon(p.root) : null;
      return {
        uid: p.uid,
        name: p.title,
        icon: found === null || found === 'unusable' ? null : `/p/${p.uid}/icon?v=${found.version}`,
        root: p.root,
        available: p.available,
        cli: nameCount.get(p.name.toLowerCase()) === 1 ? p.name : p.uid.slice(0, 8),
        pending: null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, M().lang) || a.root.localeCompare(b.root));
}

function withOpen<T>(root: string, fn: (ctx: ProjectContext) => T): T {
  const ctx = openProject(root);
  try {
    return fn(ctx);
  } finally {
    ctx.close();
  }
}

type Listed = ListedProject;

function summaries(links: ProjectLink[]): Listed[] {
  return links.map((p) => {
    if (!p.available) return { ...p, summary: null };
    try {
      const { summary, savings, lobes, lastAgent } = withOpen(p.root, (ctx) => {
        const s = getSummary(ctx);
        return { summary: s, lobes: lobeCounts(ctx, s), savings: tokenSavings(ctx, { recent: 0 }), lastAgent: agentActivity(ctx)[0] ?? null };
      });
      return { ...p, pending: summary.approvals.pending + summary.questions.blocking, summary, savings, lobes, lastAgent };
    } catch (err) {
      return { ...p, summary: null, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

interface Page {
  status: number;
  title: string;
  current: string | null;
  body: Html;
}

const errorPage = (status: number, message: string): Page => {
  const m = M().common;
  return {
    status,
    title: m.error,
    current: null,
    body: standalone(status === 404 ? m.notFound : status === 403 ? m.notAllowed : m.somethingWrong, html`<div class="card attn"><pre>${message}</pre></div><p><a href="/">${m.allProjects}</a></p>`),
  };
};

/** A path on this dashboard to come back to; anything else (other sites, odd paths) becomes "/". */
export function safeBack(value: string | null): string {
  if (value === null || value.length > 500 || !value.startsWith('/') || value.startsWith('//') || /[\\\s]/.test(value)) return '/';
  return value;
}

const isLanguage = (v: string | null | undefined): v is Language => v != null && (LANGUAGES as readonly string[]).includes(v);
const isColor = (v: string | null | undefined): v is Color => v != null && (COLORS as readonly string[]).includes(v);
const isTheme = (v: string | null | undefined): v is Theme => v != null && (THEMES as readonly string[]).includes(v);

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        resolve(null);
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function cookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

export function createUiServer(opts: UiOptions = {}): Server {
  const home = opts.home ?? projectbrainHome();
  const approvals = opts.approvals;
  const startedAt = new Date().toISOString();
  const connectEnv: ConnectEnv = { claudeConfig: opts.claudeConfig ?? claudeConfigFile() };
  const headers = securityHeaders(approvals !== undefined);
  const sessions = new Set<string>();
  const challenges = new Map<string, Challenge>();
  /** Answers typed and not sent, by session, project and question: a person can leave a card and come back. In memory only. */
  const drafts = new Map<string, string>();
  const draftKey = (session: string | null, uid: string, ref: string): string => `${session} ${uid} ${ref}`;
  function keepDraft(key: string, text: string): void {
    drafts.delete(key);
    if (text.trim() !== '') drafts.set(key, text.slice(0, MAX_DRAFT));
    // The oldest ones go first, so a dashboard that runs for weeks does not collect them.
    for (const old of drafts.keys()) if (drafts.size > MAX_DRAFTS) drafts.delete(old);
  }
  let signInUsed = false;
  const live = liveChanges(home);
  const run = secret(6);

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer, head: boolean, extra: Record<string, string> = {}) => {
    res.writeHead(status, { ...headers, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...extra });
    res.end(head ? undefined : body);
  };
  const redirect = (res: ServerResponse, location: string, extra: Record<string, string> = {}) => {
    res.writeHead(303, { ...headers, Location: location, 'Content-Length': 0, ...extra });
    res.end();
  };

  const sessionOf = (req: IncomingMessage): string | null => {
    const value = cookie(req, SESSION_COOKIE);
    if (value === null) return null;
    for (const s of sessions) if (sameSecret(s, value)) return s;
    return null;
  };

  const footer = (session: string | null) =>
    approvals === undefined ? undefined : session === null ? M().server.notSignedInFooter : M().server.signedInFooter;

  /** Language: this browser's choice, else the machine's settings, else the browser's languages, else English. */
  const preferences = (req: IncomingMessage): Preferences => {
    const settings = readSettingsOrDefaults(home);
    const langCookie = cookie(req, LANG_COOKIE);
    const themeCookie = cookie(req, THEME_COOKIE);
    const colorCookie = cookie(req, COLOR_COOKIE);
    const header = req.headers['accept-language'];
    return {
      language: isLanguage(langCookie) ? langCookie : (settings.language ?? languageFromAcceptHeader(Array.isArray(header) ? header[0] : header) ?? 'en'),
      theme: isTheme(themeCookie) ? themeCookie : (settings.theme ?? 'auto'),
      color: isColor(colorCookie) ? colorCookie : (settings.color ?? COLORS[0]),
      live: cookie(req, LIVE_COOKIE) === '1',
      folded: cookie(req, FOLD_COOKIE) === '1',
    };
  };

  /** A single-use form token for these requests of this project, bound to this session. `rulesNamed`: see Challenge. */
  const newChallenge = (session: string, uid: string, shown: ShownRequests, rulesNamed = false): string => {
    const now = Date.now();
    for (const [id, c] of challenges) if (c.expires < now) challenges.delete(id);
    const id = secret(18);
    challenges.set(id, { session, uid, shown, rulesNamed, code: code(), expires: now + CHALLENGE_TTL_MS });
    return id;
  };

  const panelFor = (session: string | null): ApprovalPanel | undefined => {
    if (approvals === undefined) return undefined;
    return { signedIn: session !== null, challenge: (p, shown) => newChallenge(session ?? '', p.uid, shown) };
  };

  /** What Settings shows about this dashboard, the data folders and every project's database. Read-only. */
  function systemInfo(url: URL, all: Listed[], session: string | null): SystemInfo {
    return {
      url: `${url.origin}/`,
      approvals: approvals !== undefined,
      pid: process.pid,
      startedAt,
      node: process.versions.node,
      version: opts.version ?? null,
      updates: opts.updates?.state() ?? null,
      signedIn: session !== null,
      home,
      registry: registryPath(home),
      settingsFile: settingsPath(home),
      claudeConfig: connectEnv.claudeConfig,
      projects: () => all.map((p) => {
        const who = { name: p.name, uid: p.uid, icon: p.icon, root: p.root };
        if (!p.available) return { ...who, db: null };
        try {
          return { ...who, db: withOpen(p.root, databaseInfo) };
        } catch {
          return { ...who, db: null };
        }
      }),
    };
  }

  function route(url: URL, all: Listed[], session: string | null, prefs: Preferences, since: string | null): Page {
    const m = M();
    const segments = url.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
    if (segments.length === 0) return { status: 200, title: m.common.projects, current: null, body: homePage(all) };
    if (segments.length === 1 && segments[0] === 'settings') {
      return { status: 200, title: m.settings.title, current: null, body: settingsPage(prefs, safeBack(url.searchParams.get('back')), systemInfo(url, all, session), parseSection(url.searchParams.get('section'))) };
    }
    if (segments[0] !== 'p' || segments[1] === undefined) return { status: 404, title: m.common.notFound, current: null, body: notFound(m.common.noSuchPage) };

    const p = all.find((x) => x.uid === segments[1]);
    if (p === undefined) return { status: 404, title: m.common.notFound, current: null, body: notFound(m.common.notInRegistry) };
    if (!p.available) {
      return {
        status: 404,
        title: p.name,
        current: p.uid,
        body: standalone(p.name, html`<div class="card attn"><p>${m.server.missingDb(p.root)}</p>
<pre>projectbrain projects forget ${p.uid.slice(0, 8)}</pre></div>`),
      };
    }

    const [, , tab = '', item] = segments;
    const panel = panelFor(session);
    // An update would throw away a half-made selection or an open dialog, so live refresh waits;
    // and a page that decides something runs no script. A live overview links to the decisions instead.
    const deciding = panel?.signedIn === true && (((p.pending ?? 0) > 0 && ((tab === '' && !prefs.live) || tab === 'approvals')) || (tab === 'questions' && item === undefined && url.searchParams.has('card')));
    const look = tab === '' ? parseLook(url.searchParams.get('look')) : null;
    const naming = look === 'name' && panel?.signedIn === true;
    const connect = tab === '' ? parseConnect(url.searchParams) : null;
    // The wizard's first step is a form: a reload would undo the person's choice.
    if (deciding || naming || url.searchParams.has('failed') || connect?.step === 1) useView({ path: `${url.pathname}${url.search}`, live: prefs.live, held: true, folded: prefs.folded });
    const flash = (() => {
      const done = url.searchParams.get('done');
      if (done) return html`<div class="card flash" role="status">${done}</div>`;
      return undefined;
    })();
    const failed = url.searchParams.get('failed');
    const body = withOpen(p.root, (ctx): Html | null => {
      switch (tab) {
        case '':
          return overviewPage(
            ctx,
            p,
            panel,
            listLinks(ctx, home).map((l) => {
              const there = all.find((x) => x.uid === l.uid);
              return { ...l, name: there?.name ?? l.name, href: there ? `/p/${l.uid}` : null };
            }),
            connect ? connectWizard(ctx, p, connect, connectEnv) : look === 'name' ? nameDialog(p, ctx.projectName, naming) : look === 'icon' ? iconDialog(p, projectIcon(p.root)) : undefined,
            since,
          );
        case 'tasks':
          return item === undefined ? tasksPage(ctx, p, parseBoardQuery(url.searchParams)) : taskPage(ctx, p, parseRef(item, 'task').id);
        case 'phases':
          return item === undefined ? phasesPage(ctx, p, url.searchParams) : phasePage(ctx, p, parseRef(item, 'phase').id);
        case 'approvals':
          if (item !== undefined) return approvalPage(ctx, p, parseRef(item, 'approval').id, panel);
          return approvalsPage(ctx, p, panel, flash, failed ? errorDialog(p, failed) : undefined, url.searchParams);
        case 'decisions':
          return item === undefined ? decisionsPage(ctx, p, url.searchParams) : decisionPage(ctx, p, parseRef(item, 'decision').id);
        case 'rules':
          return item === undefined ? rulesPage(ctx, p, url.searchParams) : rulePage(ctx, p, parseRef(item, 'rule').id);
        case 'memory':
          return item === undefined ? memoryPage(ctx, p, url.searchParams) : memoryEntryPage(ctx, p, parseRef(item, 'memory').id);
        case 'questions':
          if (item !== undefined) {
            const id = parseRef(item, 'question').id;
            const looks = Number(url.searchParams.get('sent') ?? 0);
            if (looks >= 1 && looks < ANSWER_LOOKS && answerReaders(ctx, id).length === 0) {
              useView({ path: url.pathname, held: true, folded: prefs.folded, next: `/p/${p.uid}/questions/Q-${id}?sent=${looks + 1}` });
            }
            return questionPage(ctx, p, id, panel);
          }
          const way = url.searchParams.get('way');
          return questionsPage(ctx, p, url.searchParams, panel, deciding && panel ? questionDeck(ctx, p, panel, {
            card: url.searchParams.get('card') ?? '',
            saved: QUESTION_REF.test(url.searchParams.get('saved') ?? '') ? url.searchParams.get('saved') : null,
            failed,
            way: way === 'next' || way === 'back' ? way : null,
            draft: (ref) => drafts.get(draftKey(session, p.uid, ref)) ?? '',
          }) : undefined);
        case 'notes':
          return item === undefined ? notesPage(ctx, p, url.searchParams) : notePage(ctx, p, parseRef(item, 'handoff').id);
        case 'journal':
          return journalPage(ctx, p, url.searchParams);
        case 'health':
          return healthPage(ctx, p);
        case 'savings':
          return savingsPage(ctx, p);
        case 'search':
          return item === undefined ? searchPage(ctx, p, url.searchParams.get('q') ?? '') : null;
        default:
          return null;
      }
    });
    if (body === null) return { status: 404, title: m.common.notFound, current: p.uid, body: notFound(m.common.noSuchPage) };
    const title = tab === 'search' ? `${m.search.title} · ${p.name}` : item ? `${item} · ${p.name}` : p.name;
    return { status: 200, title, current: p.uid, body };
  }

  /** On the project list and a project's overview only, so that work elsewhere is not interrupted. */
  function noticeFor(url: URL, session: string | null, skipped: string | null): Html | undefined {
    if (opts.updates === undefined || url.search !== '' || !/^\/(p\/[0-9a-f]{32}\/?)?$/.test(url.pathname)) return undefined;
    const { allowed, newer } = opts.updates.state();
    if (allowed === null && session !== null) return updatesQuestion(url.pathname);
    return newer !== null && newer !== skipped ? newVersion(newer, opts.updates.current, url.pathname) : undefined;
  }

  /** POST /settings/updates from a signed-in session: may this dashboard ask npm for new versions? */
  async function handleUpdates(req: IncomingMessage, res: ServerResponse, port: number): Promise<void> {
    const posted = await signedForm(req, res, port);
    if (posted === null) return;
    const value = posted.form.get('updates');
    if (value !== 'on' && value !== 'off') {
      refuse(res)(400, 'Choose on or off.');
      return;
    }
    try {
      updateSetting('updates', value, home);
    } catch (err) {
      refuse(res)(500, err instanceof Error ? err.message : String(err));
      return;
    }
    // The person just said yes, so the page they come back to can already have the answer.
    await opts.updates?.look();
    redirect(res, safeBack(posted.form.get('back')));
  }

  /** POST /p/<uid>/name from a signed-in session: what the dashboard calls the project; blank goes back to the folder's name. */
  async function handleName(req: IncomingMessage, res: ServerResponse, url: URL, port: number): Promise<void> {
    const posted = await signedForm(req, res, port);
    if (posted === null) return;
    const uid = url.pathname.split('/')[2] ?? '';
    try {
      setProjectTitle(uid, posted.form.get('name'), home);
    } catch (err) {
      const status = isPbError(err) ? (err.code === 'NOT_FOUND' ? 404 : 400) : 500;
      refuse(res)(status, err instanceof Error ? err.message : String(err));
      return;
    }
    redirect(res, `/p/${uid}`);
  }

  const refuse = (res: ServerResponse) => (status: number, message: string): null => {
    send(res, status, 'text/plain; charset=utf-8', `${message}\n`, false);
    return null;
  };

  /**
   * The form of a post that a signed-in person sent from a dashboard page; anything else is
   * answered here and gives null.
   */
  async function signedForm(req: IncomingMessage, res: ServerResponse, port: number): Promise<{ session: string; form: URLSearchParams } | null> {
    const deny = refuse(res);
    // The post must come from a dashboard page: a loopback Origin, or, where a browser hides the
    // origin ("null"), its Sec-Fetch-Site header, which pages cannot set, saying same-origin.
    const origin = req.headers.origin;
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite !== undefined && fetchSite !== 'same-origin') return deny(403, 'Forbidden: cross-site request.');
    const fromDashboard =
      origin !== undefined && origin !== 'null' ? origin.startsWith('http://') && allowedHost(origin.slice('http://'.length), port) : fetchSite === 'same-origin';
    if (!fromDashboard) return deny(403, 'Forbidden: the request did not come from the dashboard page.');
    const session = sessionOf(req);
    if (session === null) return deny(403, 'Forbidden: this browser is not signed in. Start "projectbrain ui" in your terminal; it opens a signed-in browser.');
    if (!(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')) return deny(415, 'Unsupported content type.');
    const raw = await readBody(req);
    if (raw === null) return deny(413, 'Request too large.');
    return { session, form: new URLSearchParams(raw) };
  }

  /** Takes a form token out of use; null when it is not a live one of this session and project. */
  const takeChallenge = (form: URLSearchParams, session: string, uid: string): Challenge | null => {
    const id = form.get('challenge') ?? '';
    const challenge = challenges.get(id);
    challenges.delete(id);
    return challenge === undefined || challenge.expires < Date.now() || challenge.session !== session || challenge.uid !== uid ? null : challenge;
  };

  /**
   * POST /p/<uid>/questions from a signed-in session: the person's answer to one open question the
   * form showed. The question must still be the version that was shown, so an answer never lands on
   * a question that was changed, answered or closed in between. The arrows, Skip and Close of the
   * deck send the same form with `go`: they answer nothing and only keep what was typed.
   */
  async function handleAnswer(req: IncomingMessage, res: ServerResponse, url: URL, port: number): Promise<void> {
    const posted = await signedForm(req, res, port);
    if (posted === null) return;
    const { session, form } = posted;
    const uid = url.pathname.split('/')[2] ?? '';
    const list = `/p/${uid}/questions`;
    const deck = (card: string | null, more: Record<string, string> = {}) => redirect(res, `${list}?${Object.entries({ card: card ?? 'done', ...more }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`);
    useLanguage(preferences(req).language);
    const m = M().ask;
    const ref = form.get('ref') ?? '';
    const fail = (message: string) => deck(QUESTION_REF.test(ref) ? ref : 'first', { failed: message });
    try {
      const shown = takeChallenge(form, session, uid)?.shown.get(ref);
      const project = listRegisteredProjects(home).find((p) => p.uid === uid && p.available);
      if (project === undefined) {
        refuse(res)(404, 'Unknown project.');
        return;
      }
      const answer = (form.get('answer') ?? '').replace(/\r\n/g, '\n').trim();
      // Kept until it is sent, so nothing that goes wrong here costs the person their text.
      const draft = draftKey(session, uid, ref);
      if (QUESTION_REF.test(ref)) keepDraft(draft, answer);
      const go = form.get('go');
      if (go === 'close') return redirect(res, list);
      if (go === 'next' || go === 'prev') {
        const card = withOpen(project.root, (ctx) => cardBeside(openQuestions(ctx), ref, go === 'next' ? 1 : -1));
        return deck(card ?? ref, { way: go === 'prev' ? 'back' : 'next' });
      }
      if (shown === undefined) return fail(m.expired);
      if (answer === '') return fail(m.empty);
      const next = withOpen(project.root, (ctx) => {
        if (ctx.uid !== uid) throw new Error('the project at this path changed');
        const id = parseRef(ref, 'question').id;
        if (getQuestion(ctx, id).status !== 'open') throw new PbError('VERSION_CONFLICT', m.changed(ref));
        const beside = cardBeside(openQuestions(ctx), ref, 1);
        answerQuestion(ctx, id, { answer }, Number(shown), UI_ACTOR);
        return beside;
      });
      drafts.delete(draft);
      deck(next, { way: 'next', saved: ref });
    } catch (err) {
      fail(isPbError(err) && err.code === 'VERSION_CONFLICT' ? m.changed(ref) : isPbError(err) || err instanceof Error ? err.message : String(err));
    } finally {
      useLanguage('en');
    }
  }

  /**
   * POST /p/<uid>/approvals from a signed-in session: approve or reject one request, the selected
   * ones or all that the form showed. Approving a mandatory rule first shows a confirmation page.
   * An approval covers what the form showed and nothing else: a request that changed since, or
   * that the form did not show completely, is not approved.
   */
  async function handleDecision(req: IncomingMessage, res: ServerResponse, url: URL, port: number): Promise<void> {
    const posted = await signedForm(req, res, port);
    if (posted === null) return;
    const { session, form } = posted;
    const deny = refuse(res);

    const uid = url.pathname.split('/')[2] ?? '';
    const back = `/p/${uid}/approvals`;
    const prefs = preferences(req);
    useLanguage(prefs.language);
    const m = M().server;
    const fail = (message: string) => redirect(res, `${back}?failed=${encodeURIComponent(`${message} ${m.nothingChanged}`)}`);
    const challenge = takeChallenge(form, session, uid);
    if (challenge === null) return fail(m.expired);

    const approveValue = form.get('approve');
    const rejectValue = form.get('reject');
    const decision = approveValue !== null ? 'approve' : rejectValue !== null ? 'reject' : null;
    if (decision === null) return fail(m.choose);
    const which = (approveValue ?? rejectValue)!;
    const refs = which === 'all' ? [...challenge.shown.keys()].filter((r) => decision === 'reject' || challenge.shown.get(r) !== null) : which === 'selected' ? [...new Set(form.getAll('ref'))] : [which];
    if (refs.length === 0) return fail(m.selectSome);
    if (refs.some((r) => !challenge.shown.has(r))) return fail(m.expired);
    const cut = refs.filter((r) => challenge.shown.get(r) === null);
    if (decision === 'approve' && cut.length > 0) return fail(m.notAllShown(cut.join(', ')));
    const reason = (form.get('reason') ?? '').trim();

    const project = listRegisteredProjects(home).find((p) => p.uid === uid && p.available);
    if (project === undefined || approvals === undefined) {
      deny(404, 'Unknown project.');
      return;
    }
    const link = () => projectLinks(home).find((l) => l.uid === uid)!;
    try {
      const outcome = withOpen(project.root, (ctx) => {
        if (ctx.uid !== uid) throw new Error('the project at this path changed');
        const items = refs.map((ref) => ({ ref, id: parseRef(ref, 'approval').id }));
        // A dialog over the approvals page, with a fresh form token for the same requests as the
        // first form showed them: a change in between is noticed when the dialog is answered.
        const withDialog = (title: string, dialog: (challengeId: string) => Html, rulesNamed = false) => {
          const link = projectLinks(home).find((l) => l.uid === uid)!;
          const body = approvalsPage(ctx, link, panelFor(session), undefined, dialog(newChallenge(session, uid, new Map(refs.map((r) => [r, challenge.shown.get(r) ?? null])), rulesNamed)));
          return { dialogPage: body, title };
        };
        if (decision === 'reject' && reason === '') {
          const views = items.map((i) => getApproval(ctx, i.id).approval);
          return withDialog(m.rejectTitle(refs.length === 1 ? refs[0]! : String(refs.length)), (c) => rejectDialog(link(), views, c));
        }
        if (decision === 'approve' && !challenge.rulesNamed) {
          const views = items.map((i) => getApproval(ctx, i.id).approval);
          const mandatory = mandatoryRefs(ctx, views);
          if (mandatory.size > 0) {
            const rules = views
              .filter((a) => mandatory.has(a.ref))
              .map((a) => {
                const t = getApproval(ctx, parseRef(a.ref, 'approval').id).target;
                return { ref: a.ref, target: a.target, text: 'text' in t ? t.text : a.summary };
              });
            return withDialog(m.confirmTitle(rules.length), (c) => mandatoryDialog(link(), refs, rules, c), true);
          }
        }
        const done: ApprovalView[] = [];
        const failed: string[] = [];
        for (const i of items) {
          try {
            done.push(decision === 'approve' ? approvals.approve(ctx, i.id, challenge.code, challenge.shown.get(i.ref) ?? '') : approvals.reject(ctx, i.id, reason, challenge.code));
          } catch (err) {
            if (isPbError(err) && err.code === 'APPROVAL_STALE') failed.push(m.stale(i.ref));
            else failed.push(m.failedOne(i.ref, isPbError(err) || err instanceof Error ? err.message : String(err)));
          }
        }
        return { done, failed };
      });
      if ('dialogPage' in outcome) {
        const links = summaries(projectLinks(home));
        send(res, 200, 'text/html; charset=utf-8', layout(outcome.title, links, uid, outcome.dialogPage, { footer: footer(session), theme: prefs.theme, color: prefs.color, path: back, updated: opts.outdated?.() ?? false }).value, false);
        return;
      }
      const { done, failed } = outcome;
      const status = (v: ApprovalView) => M().status[v.status] ?? v.status;
      const message =
        done.length === 1 ? m.done(done[0]!.ref, status(done[0]!), done[0]!.summary) : done.length > 1 ? m.resolved(done.length, status(done[0]!), done.map((d) => d.ref).join(', ')) : '';
      if (failed.length > 0) {
        redirect(res, `${back}?failed=${encodeURIComponent([message, ...failed].filter(Boolean).join(' '))}`);
        return;
      }
      redirect(res, `${back}?done=${encodeURIComponent(message)}`);
    } catch (err) {
      fail(isPbError(err) || err instanceof Error ? err.message : String(err));
    } finally {
      useLanguage('en');
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse, port: number): Promise<void> {
    const head = req.method === 'HEAD';
    if (!allowedHost(req.headers.host, port)) {
      send(res, 403, 'text/plain; charset=utf-8', 'Forbidden: open the dashboard at http://127.0.0.1 or http://localhost.\n', head);
      return;
    }
    const url = new URL(req.url ?? '/', `http://${UI_HOST}:${port}`);

    if (req.method === 'POST' && approvals !== undefined && /^\/p\/[0-9a-f]{32}\/approvals$/.test(url.pathname)) {
      await handleDecision(req, res, url, port);
      return;
    }
    if (req.method === 'POST' && approvals !== undefined && /^\/p\/[0-9a-f]{32}\/questions$/.test(url.pathname)) {
      await handleAnswer(req, res, url, port);
      return;
    }
    if (req.method === 'POST' && approvals !== undefined && /^\/p\/[0-9a-f]{32}\/name$/.test(url.pathname)) {
      await handleName(req, res, url, port);
      return;
    }
    if (req.method === 'POST' && approvals !== undefined && url.pathname === '/settings/updates') {
      await handleUpdates(req, res, port);
      return;
    }
    if (req.method !== 'GET' && !head) {
      send(res, 405, 'text/plain; charset=utf-8', 'The ProjectBrain dashboard only shows information here.\n', false, { Allow: 'GET, HEAD' });
      return;
    }
    if (url.pathname === '/style.css') {
      const color = url.searchParams.get('color');
      send(res, 200, 'text/css; charset=utf-8', styleIn(isColor(color) ? color : COLORS[0], STYLE), head);
      return;
    }
    const font = /^\/fonts\/(\d{3})\.woff2$/.exec(url.pathname);
    if (font) {
      // The bundled typeface; it never changes within a version, so browsers may keep it.
      const file = fontFile(Number(font[1]));
      if (file) send(res, 200, 'font/woff2', file, head, { 'Cache-Control': 'public, max-age=604800, immutable' });
      else send(res, 404, 'text/plain; charset=utf-8', 'not found\n', head);
      return;
    }
    const iconOf = /^\/p\/([0-9a-f]{32})\/icon$/.exec(url.pathname);
    if (iconOf) {
      const project = listRegisteredProjects(home).find((p) => p.uid === iconOf[1] && p.available);
      const found = project === undefined ? null : projectIcon(project.root);
      if (found === null || found === 'unusable') send(res, 404, 'text/plain; charset=utf-8', 'not found\n', head);
      else send(res, 200, found.type, found.bytes, head, { 'Content-Security-Policy': ICON_POLICY });
      return;
    }
    if (url.pathname === '/live.js') {
      send(res, 200, 'text/javascript; charset=utf-8', LIVE_SCRIPT, head);
      return;
    }
    if (url.pathname === '/live') {
      // Another site cannot read the stream, and it may not hold connections open either.
      const site = req.headers['sec-fetch-site'];
      if (site !== undefined && site !== 'same-origin') send(res, 403, 'text/plain; charset=utf-8', 'Forbidden: cross-site request.\n', head);
      else if (head) send(res, 200, 'text/event-stream; charset=utf-8', '', true);
      else if (!live.listen(req, res, headers)) send(res, 503, 'text/plain; charset=utf-8', 'Too many live pages.\n', false);
      return;
    }
    if (url.pathname === '/favicon.ico') {
      send(res, 404, 'text/plain; charset=utf-8', 'not found\n', head);
      return;
    }
    const signIn = /^\/session\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
    if (signIn) {
      // Opening the link again (a reload, a restored tab) from the browser it already signed in
      // is not an error: that browser has its session, so it just goes to the dashboard.
      if (approvals !== undefined && signInUsed && sessionOf(req) !== null) {
        redirect(res, '/');
        return;
      }
      if (approvals === undefined || signInUsed || !sameSecret(signIn[1]!, approvals.signInToken)) {
        send(res, 403, 'text/plain; charset=utf-8', 'This sign-in link is not valid or was already used. Restart "projectbrain ui" in your terminal for a new one.\n', head);
        return;
      }
      signInUsed = true;
      const s = secret();
      sessions.add(s);
      redirect(res, '/', { 'Set-Cookie': `${SESSION_COOKIE}=${s}; HttpOnly; SameSite=Strict; Path=/` });
      return;
    }

    // GET /settings?lang=..&theme=..&live=..: remember the choice in this browser, then go back.
    if (url.pathname === '/settings' && ['lang', 'theme', 'color', 'live', 'fold', 'skip'].some((k) => url.searchParams.has(k))) {
      const lang = url.searchParams.get('lang');
      const theme = url.searchParams.get('theme');
      const color = url.searchParams.get('color');
      const back = safeBack(url.searchParams.get('back'));
      const cookies: string[] = [];
      const attrs = `HttpOnly; SameSite=Strict; Path=/; Max-Age=${PREF_MAX_AGE}`;
      if (isLanguage(lang)) cookies.push(`${LANG_COOKIE}=${lang}; ${attrs}`);
      if (isTheme(theme)) cookies.push(`${THEME_COOKIE}=${theme}; ${attrs}`);
      if (isColor(color)) cookies.push(`${COLOR_COOKIE}=${color}; ${attrs}`);
      const live = url.searchParams.get('live');
      if (live === '1') cookies.push(`${LIVE_COOKIE}=1; ${attrs}`);
      else if (live === '0') cookies.push(`${LIVE_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      const fold = url.searchParams.get('fold');
      // Another site may link here, but it cannot fold away what the person is about to approve.
      const fromElsewhere = !['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'] as string | undefined);
      if (fold === '1' && !fromElsewhere) cookies.push(`${FOLD_COOKIE}=1; ${attrs}`);
      else if (fold === '0') cookies.push(`${FOLD_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      const skip = url.searchParams.get('skip');
      if (skip !== null && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(skip)) cookies.push(`${SKIP_COOKIE}=${skip}; ${attrs}`);
      const target = url.searchParams.get('stay') === '1' ? `/settings?${new URLSearchParams({ back }).toString()}` : back;
      res.writeHead(303, { ...headers, Location: target, 'Content-Length': 0, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
      res.end();
      return;
    }

    // Not waited for: what npm answers is on the next page.
    void opts.updates?.look();
    const prefs = preferences(req);
    useLanguage(prefs.language);
    const nonce = secret(18);
    const session = sessionOf(req);
    const notice = noticeFor(url, session, cookie(req, SKIP_COOKIE));
    // Settings and the question about new versions are forms, so those pages wait too.
    const asking = url.pathname === '/settings' || (notice !== undefined && opts.updates?.state().allowed === null);
    useView({ path: `${url.pathname}${url.search}`, live: prefs.live, held: asking, folded: prefs.folded, nonce, run });
    try {
      // Opening a project's overview marks the visit, so the next one can say what happened since.
      const seen = /^\/p\/([0-9a-f]{32})\/?$/.exec(url.pathname);
      const seenCookie = seen ? `${SEEN_COOKIE}${seen[1]!.slice(0, 8)}` : '';
      const visit = seen ? nextVisit(cookie(req, seenCookie), Date.now()) : null;
      let page: Page;
      let links: ProjectLink[] = [];
      try {
        const all = summaries(projectLinks(home));
        links = all;
        page = route(url, all, session, prefs, visit?.since ?? null);
      } catch (err) {
        const message = isPbError(err) || err instanceof Error ? err.message : String(err);
        page = errorPage(isPbError(err) && (err.code === 'NOT_FOUND' || err.code === 'VALIDATION') ? 404 : 500, message);
      }
      const path = `${url.pathname}${url.search}`;
      // Whatever a page says about itself: one with a form that posts never carries the script.
      if (page.body.value.includes('method="post"')) useView({ ...view, held: true });
      send(res, page.status, 'text/html; charset=utf-8', layout(page.title, links, page.current, page.body, { footer: footer(session), theme: prefs.theme, color: prefs.color, path, updated: opts.outdated?.() ?? false, notice }).value, head, {
        ...(scripted() ? { 'Content-Security-Policy': livePolicy(nonce) } : {}),
        ...(visit && page.status === 200 ? { 'Set-Cookie': `${seenCookie}=${visit.cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${PREF_MAX_AGE}` } : {}),
      });
    } finally {
      useLanguage('en');
      useView({});
    }
  }

  const server = createServer((req, res) => {
    const port = (server.address() as AddressInfo | null)?.port ?? opts.port ?? DEFAULT_UI_PORT;
    handle(req, res, port).catch(() => {
      if (!res.headersSent) send(res, 500, 'text/plain; charset=utf-8', 'internal error\n', false);
      else res.end();
    });
  });
  return server;
}

/** Starts the dashboard on 127.0.0.1 only. Resolves once it listens. */
export function startUiServer(opts: UiOptions = {}): Promise<{ server: Server; url: string; port: number; close(): Promise<void> }> {
  const server = createUiServer(opts);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? DEFAULT_UI_PORT, UI_HOST, () => {
      server.off('error', reject);
      const port = (server.address() as AddressInfo).port;
      resolve({
        server,
        port,
        url: `http://${UI_HOST}:${port}/`,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

/** A fresh one-time sign-in token for UiApprovals. */
export const newSignInToken = (): string => secret();
