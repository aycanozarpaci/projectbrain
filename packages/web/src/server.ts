import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  agentActivity,
  claudeConfigFile,
  databaseInfo,
  registryPath,
  settingsPath,
  getApproval,
  getSummary,
  languageFromAcceptHeader,
  LANGUAGES,
  listLinks,
  listRegisteredProjects,
  openProject,
  projectbrainHome,
  readSettingsOrDefaults,
  THEMES,
  tokenSavings,
  type Language,
  type ProjectContext,
  type Theme,
} from '@projectbrain/core';
import { isPbError, parseRef, type ApprovalView } from '@projectbrain/shared';
import { html, type Html } from './html.js';
import { M, useLanguage } from './i18n.js';
import {
  approvalsPage,
  errorDialog,
  mandatoryDialog,
  rejectDialog,
  decisionsPage,
  healthPage,
  homePage,
  journalPage,
  layout,
  memoryPage,
  notesPage,
  notFound,
  overviewPage,
  phasePage,
  phasesPage,
  connectWizard,
  parseConnect,
  type ConnectEnv,
  questionsPage,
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
  useView,
} from './pages.js';
import { STYLE } from './style.js';
import { fontFile } from './fonts.js';

export const DEFAULT_UI_PORT = 7999;
export const UI_HOST = '127.0.0.1';

/**
 * Approving in the browser. The web package cannot approve anything by itself: the CLI passes
 * these functions only when a person started `projectbrain ui --allow-approvals` in an
 * interactive terminal, and the sign-in token is shown only in that terminal.
 */
export interface UiApprovals {
  /** One-time token for /session/<token>; it sets the session cookie. */
  signInToken: string;
  approve(ctx: ProjectContext, approvalId: number, code: string): ApprovalView;
  reject(ctx: ProjectContext, approvalId: number, reason: string, code: string): ApprovalView;
}

export interface UiOptions {
  /** 0 picks a free port (tests). */
  port?: number;
  /** Folder of the project registry; defaults to ~/.projectbrain. */
  home?: string;
  approvals?: UiApprovals;
  /** The CLI entry point, so the connect wizard can show the exact `claude mcp add` line. */
  cliBin?: string;
  /** Claude Code's settings file, read by the connect wizard; defaults to ~/.claude.json. */
  claudeConfig?: string;
  /** The ProjectBrain version, shown in Settings. */
  version?: string;
  /** True once a newer ProjectBrain is on disk than the one this dashboard runs (see core watchCode). */
  outdated?: () => boolean;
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

/**
 * No scripts at all. Forms may go only to the dashboard itself: the search form (GET) always,
 * approval forms (POST) only when approvals are on; without them the server refuses every POST.
 */
export function securityHeaders(_approvals: boolean): Record<string, string> {
  return {
    ...BASE_HEADERS,
    'Content-Security-Policy': "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  };
}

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
const LIVE_COOKIE = 'pb_live';
const PREF_MAX_AGE = 365 * 24 * 3600;
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const MAX_BODY = 8 * 1024;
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
  refs: string[];
  /** Passed to the trusted core as the confirmation; the person never types it. */
  code: string;
  expires: number;
}

function projectLinks(home: string): ProjectLink[] {
  const listed = listRegisteredProjects(home);
  const nameCount = new Map<string, number>();
  for (const p of listed) nameCount.set(p.name.toLowerCase(), (nameCount.get(p.name.toLowerCase()) ?? 0) + 1);
  return listed.map((p) => ({
    uid: p.uid,
    name: p.name,
    root: p.root,
    available: p.available,
    cli: nameCount.get(p.name.toLowerCase()) === 1 ? p.name : p.uid.slice(0, 8),
    pending: null,
  }));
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
      const { summary, savings, lastAgent } = withOpen(p.root, (ctx) => ({ summary: getSummary(ctx), savings: tokenSavings(ctx, { recent: 0 }), lastAgent: agentActivity(ctx)[0] ?? null }));
      return { ...p, pending: summary.approvals.pending + summary.questions.blocking, summary, savings, lastAgent };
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
  const connectEnv: ConnectEnv = { cliBin: opts.cliBin ?? null, claudeConfig: opts.claudeConfig ?? claudeConfigFile(), platform: process.platform };
  const headers = securityHeaders(approvals !== undefined);
  const sessions = new Set<string>();
  const challenges = new Map<string, Challenge>();
  let signInUsed = false;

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
  const preferences = (req: IncomingMessage): { language: Language; theme: Theme; live: boolean } => {
    const settings = readSettingsOrDefaults(home);
    const langCookie = cookie(req, LANG_COOKIE);
    const themeCookie = cookie(req, THEME_COOKIE);
    const header = req.headers['accept-language'];
    return {
      language: isLanguage(langCookie) ? langCookie : (settings.language ?? languageFromAcceptHeader(Array.isArray(header) ? header[0] : header) ?? 'en'),
      theme: isTheme(themeCookie) ? themeCookie : (settings.theme ?? 'auto'),
      live: cookie(req, LIVE_COOKIE) === '1',
    };
  };

  /** A single-use form token for these requests of this project, bound to this session. */
  const newChallenge = (session: string, uid: string, refs: string[]): string => {
    const now = Date.now();
    for (const [id, c] of challenges) if (c.expires < now) challenges.delete(id);
    const id = secret(18);
    challenges.set(id, { session, uid, refs, code: code(), expires: now + CHALLENGE_TTL_MS });
    return id;
  };

  const panelFor = (session: string | null): ApprovalPanel | undefined => {
    if (approvals === undefined) return undefined;
    return { signedIn: session !== null, challenge: (p, refs) => newChallenge(session ?? '', p.uid, refs) };
  };

  /** What Settings shows about this dashboard, the data folders and every project's database. Read-only. */
  function systemInfo(url: URL, all: Listed[]): SystemInfo {
    return {
      url: `${url.origin}/`,
      approvals: approvals !== undefined,
      pid: process.pid,
      startedAt,
      node: process.versions.node,
      version: opts.version ?? null,
      home,
      registry: registryPath(home),
      settingsFile: settingsPath(home),
      claudeConfig: connectEnv.claudeConfig,
      projects: all.map((p) => {
        if (!p.available) return { name: p.name, uid: p.uid, root: p.root, db: null };
        try {
          return { name: p.name, uid: p.uid, root: p.root, db: withOpen(p.root, databaseInfo) };
        } catch {
          return { name: p.name, uid: p.uid, root: p.root, db: null };
        }
      }),
    };
  }

  function route(url: URL, all: Listed[], session: string | null, prefs: { language: Language; theme: Theme; live: boolean }): Page {
    const m = M();
    const segments = url.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
    if (segments.length === 0) return { status: 200, title: m.common.projects, current: null, body: homePage(all) };
    if (segments.length === 1 && segments[0] === 'settings') {
      return { status: 200, title: m.settings.title, current: null, body: settingsPage(prefs, safeBack(url.searchParams.get('back')), systemInfo(url, all)) };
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
    // A reload would throw away a half-made selection or an open dialog, so live refresh waits.
    const deciding = panel?.signedIn === true && (p.pending ?? 0) > 0 && (tab === '' || tab === 'approvals');
    const connect = tab === '' ? parseConnect(url.searchParams) : null;
    // The wizard's first step is a form: a reload would undo the person's choice.
    if (deciding || url.searchParams.has('failed') || connect?.step === 1) useView({ path: `${url.pathname}${url.search}`, live: prefs.live, held: true });
    const flash = (() => {
      const done = url.searchParams.get('done');
      const failed = url.searchParams.get('failed');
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
            listLinks(ctx, home).map((l) => ({ ...l, href: all.some((x) => x.uid === l.uid) ? `/p/${l.uid}` : null })),
            connect ? connectWizard(ctx, p, connect, connectEnv) : undefined,
          );
        case 'tasks':
          return item === undefined ? tasksPage(ctx, p, parseBoardQuery(url.searchParams)) : taskPage(ctx, p, parseRef(item, 'task').id);
        case 'phases':
          return item === undefined ? phasesPage(ctx, p) : phasePage(ctx, p, parseRef(item, 'phase').id);
        case 'approvals':
          return approvalsPage(ctx, p, panel, flash, failed ? errorDialog(p, failed) : undefined);
        case 'decisions':
          return decisionsPage(ctx, p);
        case 'rules':
          return rulesPage(ctx, p);
        case 'memory':
          return memoryPage(ctx, p, url.searchParams.get('status'));
        case 'questions':
          return questionsPage(ctx, p);
        case 'notes':
          return notesPage(ctx, p);
        case 'journal':
          return journalPage(ctx, p);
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

  /**
   * POST /p/<uid>/approvals from a signed-in session: approve or reject one request, the selected
   * ones or all that the form showed. Approving a mandatory rule first shows a confirmation page.
   */
  async function handleDecision(req: IncomingMessage, res: ServerResponse, url: URL, port: number): Promise<void> {
    const deny = (status: number, message: string) => send(res, status, 'text/plain; charset=utf-8', `${message}\n`, false);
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
    const form = new URLSearchParams(raw);

    const uid = url.pathname.split('/')[2] ?? '';
    const back = `/p/${uid}/approvals`;
    const prefs = preferences(req);
    useLanguage(prefs.language);
    const m = M().server;
    const fail = (message: string) => redirect(res, `${back}?failed=${encodeURIComponent(`${message} ${m.nothingChanged}`)}`);
    const challengeId = form.get('challenge') ?? '';
    const challenge = challenges.get(challengeId);
    challenges.delete(challengeId);
    if (challenge === undefined || challenge.expires < Date.now() || challenge.session !== session || challenge.uid !== uid) return fail(m.expired);

    const approveValue = form.get('approve');
    const rejectValue = form.get('reject');
    const decision = approveValue !== null ? 'approve' : rejectValue !== null ? 'reject' : null;
    if (decision === null) return fail(m.choose);
    const which = (approveValue ?? rejectValue)!;
    const refs = which === 'all' ? challenge.refs : which === 'selected' ? [...new Set(form.getAll('ref'))] : [which];
    if (refs.length === 0) return fail(m.selectSome);
    if (refs.some((r) => !challenge.refs.includes(r))) return fail(m.expired);
    const reason = (form.get('reason') ?? '').trim();

    const project = listRegisteredProjects(home).find((p) => p.uid === uid && p.available);
    if (project === undefined || approvals === undefined) return deny(404, 'Unknown project.');
    const link = () => projectLinks(home).find((l) => l.uid === uid)!;
    try {
      const outcome = withOpen(project.root, (ctx) => {
        if (ctx.uid !== uid) throw new Error('the project at this path changed');
        const items = refs.map((ref) => ({ ref, id: parseRef(ref, 'approval').id }));
        // A dialog over the approvals page, with a fresh form token for the same requests.
        const withDialog = (title: string, dialog: (challengeId: string) => Html) => {
          const link = projectLinks(home).find((l) => l.uid === uid)!;
          const body = approvalsPage(ctx, link, panelFor(session), undefined, dialog(newChallenge(session, uid, refs)));
          return { dialogPage: body, title };
        };
        if (decision === 'reject' && reason === '') {
          const views = items.map((i) => getApproval(ctx, i.id).approval);
          return withDialog(m.rejectTitle(refs.length === 1 ? refs[0]! : String(refs.length)), (c) => rejectDialog(link(), views, c));
        }
        if (decision === 'approve' && form.get('confirmed') !== 'yes') {
          const views = items.map((i) => getApproval(ctx, i.id).approval);
          const mandatory = mandatoryRefs(ctx, views);
          if (mandatory.size > 0) {
            const rules = views
              .filter((a) => mandatory.has(a.ref))
              .map((a) => {
                const t = getApproval(ctx, parseRef(a.ref, 'approval').id).target;
                return { ref: a.ref, target: a.target, text: 'text' in t ? t.text : a.summary };
              });
            return withDialog(m.confirmTitle(rules.length), (c) => mandatoryDialog(link(), refs, rules, c));
          }
        }
        const done: ApprovalView[] = [];
        const failed: string[] = [];
        for (const i of items) {
          try {
            done.push(decision === 'approve' ? approvals.approve(ctx, i.id, challenge.code) : approvals.reject(ctx, i.id, reason, challenge.code));
          } catch (err) {
            failed.push(m.failedOne(i.ref, isPbError(err) || err instanceof Error ? err.message : String(err)));
          }
        }
        return { done, failed };
      });
      if ('dialogPage' in outcome) {
        const links = summaries(projectLinks(home));
        send(res, 200, 'text/html; charset=utf-8', layout(outcome.title, links, uid, outcome.dialogPage, { footer: footer(session), theme: prefs.theme, path: back, updated: opts.outdated?.() ?? false }).value, false);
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
    if (req.method !== 'GET' && !head) {
      send(res, 405, 'text/plain; charset=utf-8', 'The ProjectBrain dashboard only shows information here.\n', false, { Allow: 'GET, HEAD' });
      return;
    }
    if (url.pathname === '/style.css') {
      send(res, 200, 'text/css; charset=utf-8', STYLE, head);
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
    if (url.pathname === '/settings' && (url.searchParams.has('lang') || url.searchParams.has('theme') || url.searchParams.has('live'))) {
      const lang = url.searchParams.get('lang');
      const theme = url.searchParams.get('theme');
      const back = safeBack(url.searchParams.get('back'));
      const cookies: string[] = [];
      const attrs = `HttpOnly; SameSite=Strict; Path=/; Max-Age=${PREF_MAX_AGE}`;
      if (isLanguage(lang)) cookies.push(`${LANG_COOKIE}=${lang}; ${attrs}`);
      if (isTheme(theme)) cookies.push(`${THEME_COOKIE}=${theme}; ${attrs}`);
      const live = url.searchParams.get('live');
      if (live === '1') cookies.push(`${LIVE_COOKIE}=1; ${attrs}`);
      else if (live === '0') cookies.push(`${LIVE_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      const target = url.searchParams.get('stay') === '1' ? `/settings?${new URLSearchParams({ back }).toString()}` : back;
      res.writeHead(303, { ...headers, Location: target, 'Content-Length': 0, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
      res.end();
      return;
    }

    const prefs = preferences(req);
    useLanguage(prefs.language);
    useView({ path: `${url.pathname}${url.search}`, live: prefs.live, held: false });
    try {
      let page: Page;
      let links: ProjectLink[] = [];
      const session = sessionOf(req);
      try {
        const all = summaries(projectLinks(home));
        links = all;
        page = route(url, all, session, prefs);
      } catch (err) {
        const message = isPbError(err) || err instanceof Error ? err.message : String(err);
        page = errorPage(isPbError(err) && (err.code === 'NOT_FOUND' || err.code === 'VALIDATION') ? 404 : 500, message);
      }
      const path = `${url.pathname}${url.search}`;
      send(res, page.status, 'text/html; charset=utf-8', layout(page.title, links, page.current, page.body, { footer: footer(session), theme: prefs.theme, path, updated: opts.outdated?.() ?? false }).value, head);
    } finally {
      useLanguage('en');
      useView({ path: '/', live: false, held: false });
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
