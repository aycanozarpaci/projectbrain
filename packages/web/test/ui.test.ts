import { request } from 'node:http';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LANGUAGES, answerQuestion, approvalDigest, getApproval, type ProjectContext, addHandoff, addQuestion, addTask, editTask, getContext, getQuestion, getTaskDetail, moveTask, proposeMemory, submitEvidence, hookCommand, proposeImport, initProject, listApprovals, listEvents, listTasks, openProject, proposeDecision, proposeRule, recordBriefDelivery, recordContextDelivery, recordSession, takeAnswers, registerProject, setRecordLanguage, tokenSavings, updateSetting, watchUpdates } from '@projectbrain/core';
import { approve as approveShown, reject, type HumanConfirmation } from '@projectbrain/core/trusted';
import { makeTsApp, removeDir, tempDir, writeFiles } from '../../core/test/helpers.js';
import { nextVisit, safeBack, startUiServer } from '../src/server.js';
import { CATALOGS } from '../src/i18n.js';
import { ago, overviewPage, when } from '../src/pages.js';

/** A person who reads the request as it is now and approves it at once. */
const approve = (ctx: ProjectContext, id: number, human: HumanConfirmation) => approveShown(ctx, id, human, approvalDigest(getApproval(ctx, id)));

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function get(port: number, path: string, opts: { method?: string; host?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: { host: opts.host ?? `127.0.0.1:${port}`, ...opts.headers } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('read-only dashboard', () => {
  let dirs: string[];
  let home: string;
  let root: string;
  let uid: string;
  let ui: Awaited<ReturnType<typeof startUiServer>>;

  beforeEach(async () => {
    const d = tempDir();
    dirs = [d];
    home = join(d, 'home');
    root = join(d, 'shop');
    mkdirSync(root);
    makeTsApp(root);
    writeFiles(root, { 'CLAUDE.md': '# Claude\n', 'apps/web/CLAUDE.md': '# Web\n', 'README.md': `# Shop\n\n${'Long readme text. '.repeat(1000)}\n` });
    const { ctx } = initProject(root);
    try {
      uid = ctx.uid;
      addTask(ctx, { title: '<script>alert(1)</script> checkout', acceptanceCriteria: ['tests pass'], status: 'ready' }, 'agent:codex');
      proposeDecision(ctx, { title: 'Use SQLite', decision: 'Store data in a local file' }, 'agent:codex');
      addQuestion(ctx, { text: 'Which payment provider?', blocking: true, taskId: 1 }, 'agent:codex');
      addHandoff(ctx, { text: 'Cart done, payment missing', taskId: 1 }, 'agent:codex');
      registerProject({ uid: ctx.uid, name: ctx.projectName, root: ctx.root }, home);
    } finally {
      ctx.close();
    }
    ui = await startUiServer({ port: 0, home });
  });
  afterEach(async () => {
    await ui.close();
    dirs.forEach(removeDir);
  });

  const pages = ['', '/tasks', '/tasks/T-1', '/phases', '/approvals', '/decisions', '/rules', '/memory', '/memory?status=all', '/questions', '/notes', '/journal', '/health', '/savings', '/search?q=payment'];

  it('listens on 127.0.0.1 only and lists the registered projects', async () => {
    expect(ui.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    const r = await get(ui.port, '/');
    expect(r.status).toBe(200);
    expect(r.body).toContain('shop');
    expect(r.body).toContain(`/p/${uid}`);
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect((await get(ui.port, '/style.css')).headers['content-type']).toContain('text/css');
  });

  it('shows recent activity, the savings card and an empty state instead of empty lanes', async () => {
    const body = (await get(ui.port, `/p/${uid}`)).body;
    expect(body).toContain('Recent activity');
    expect(body).toContain(`proposed decision <a class="ref-link" href="/p/${uid}/decisions/D-1">D-1</a>`);
    expect(body).toContain('Use SQLite');
    expect(body).toContain(`left a handoff note on <a class="ref-link" href="/p/${uid}/tasks/T-1">T-1</a>`);
    // Task titles in the timeline are escaped like everywhere else.
    expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt; checkout');
    expect(body).not.toMatch(/<script>alert/);
    // The menu ends with the savings card on every project page.
    expect(body).toContain(`<a class="pnav-spot" href="/p/${uid}/savings">`);
    expect((await get(ui.port, `/p/${uid}/rules`)).body).toContain('Not measured yet');

    // A project with no open work shows one empty state, not three empty lanes.
    const quiet = join(dirs[0]!, 'quiet');
    mkdirSync(quiet);
    makeTsApp(quiet);
    const { ctx } = initProject(quiet);
    try {
      registerProject({ uid: ctx.uid, name: 'quiet', root: ctx.root }, home);
      const idle = (await get(ui.port, `/p/${ctx.uid}`)).body;
      expect(idle).toContain('Nothing in progress right now');
      expect(idle).not.toContain('class="board work"');
    } finally {
      ctx.close();
    }
  });

  it('shows brand marks for known agents and who is working on a card right now', async () => {
    const ctx = openProject(root);
    try {
      const t = addTask(ctx, { title: 'Wallet payments', acceptanceCriteria: ['works'], status: 'ready' }, 'agent:claude-code');
      moveTask(ctx, 2, 'in_progress', t.version, 'agent:claude-code');
    } finally {
      ctx.close();
    }
    const board = (await get(ui.port, `/p/${uid}/tasks`)).body;
    const card = board.split('<a class="task on-it" id="in_progress-1"')[1]!.split('</a>')[0]!;
    expect(card).toContain('Wallet payments');
    expect(card).toContain('<span class="av brand brand-claude xs"');
    expect(card).toContain('Working now');
    expect(card).toContain('title="claude-code is working on this task"');
    // codex created T-1 and nobody works on it: its card has the Codex mark and no live marker.
    const ready = board.split('id="col-ready"')[1]!.split('</section>')[0]!;
    expect(ready).toContain('brand-codex');
    expect(ready).not.toContain('Working now');
    // The agents panel says what each agent is on.
    const overview = (await get(ui.port, `/p/${uid}`)).body;
    expect(overview).toContain(`<a class="person-now" href="/p/${uid}/tasks/T-2">`);
  });

  it('serves its own typeface and allows fonts only from itself', async () => {
    const r = await get(ui.port, '/');
    expect(r.headers['content-security-policy']).toContain("font-src 'self'");
    for (const weight of [400, 500, 600, 700]) {
      const font = await get(ui.port, `/fonts/${weight}.woff2`);
      expect(font.status, String(weight)).toBe(200);
      expect(font.headers['content-type']).toBe('font/woff2');
      expect(font.body.startsWith('wOF2'), String(weight)).toBe(true);
    }
    expect((await get(ui.port, '/fonts/300.woff2')).status).toBe(404);
    expect((await get(ui.port, '/style.css')).body).toContain('url("/fonts/600.woff2")');
  });

  it('renders every project page, escapes stored text and runs no scripts', async () => {
    for (const page of pages) {
      const r = await get(ui.port, `/p/${uid}${page}`);
      expect(r.status, page).toBe(200);
      expect(r.body, page).not.toMatch(/<script/i);
    }
    const board = await get(ui.port, `/p/${uid}/tasks`);
    expect(board.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt; checkout');
    const overview = await get(ui.port, `/p/${uid}`);
    expect(overview.body).toContain('<code>projectbrain -p shop review</code>');
    expect(overview.body).toContain('projectbrain -p shop questions answer Q-1 &quot;your answer&quot;');
    expect(overview.body).toContain('Which payment provider?');
    expect((await get(ui.port, `/p/${uid}/tasks/T-1`)).body).toContain('Cart done, payment missing');
  });

  it('has one project menu with every page, marks where you are and never escapes text twice', async () => {
    for (const page of pages) {
      const body = (await get(ui.port, `/p/${uid}${page}`)).body;
      const menu = /<nav class="pnav-list"[^>]*>([\s\S]*?)<\/nav>/.exec(body)![1]!;
      expect([...menu.matchAll(/<a /g)].length, page).toBe(12);
      expect(menu).toMatch(/>Overview<.*>Approvals<.*>Tasks<.*>Phases<.*>Decisions<.*>Rules<.*>Memory<.*>Questions<.*>Handoff notes<.*>Journal<.*>Token use<.*>Health</s);
      expect([...menu.matchAll(/aria-current="page"/g)].length, page).toBe(page.startsWith('/search') ? 0 : 1);
      expect(body, page).toMatch(/<nav class="crumbs" aria-label="breadcrumb"><a href="\/">Projects<\/a>/);
      expect(body, page).not.toMatch(/&amp;(lt|gt|amp|quot);/);
    }
    // The task page sits under Tasks, with the task in the breadcrumbs.
    const task = (await get(ui.port, `/p/${uid}/tasks/T-1`)).body;
    expect(task).toMatch(/<a href="\/p\/[0-9a-f]+\/tasks" class="k-tasks current" aria-current="page">/);
    expect(task).toMatch(/<span aria-current="page">T-1<\/span><\/nav>/);
    // Waiting requests are counted next to Approvals.
    expect((await get(ui.port, `/p/${uid}`)).body).toMatch(/<span class="label">Approvals<\/span><span class="count attn">1<\/span>/);
  });

  it('shows an import package before approval, then its phases with their state', async () => {
    writeFiles(root, { 'docs/F02.md': '# F02\n' });
    let approvalRef = '';
    const ctx = openProject(root);
    try {
      approvalRef = proposeImport(
        ctx,
        {
          title: 'docs/phases',
          phases: [
            { key: 'F01', name: 'Login hardening', state: 'done', tasks: [{ title: 'Rotate session ids', status: 'done' }] },
            { key: 'F02', name: 'Nightly <b>risk</b> scan', state: 'waiting', stateNote: 'decision of a team mate', source: 'docs/F02.md', tasks: [{ title: 'Measure the query', status: 'backlog' }] },
          ],
          decisions: [{ key: 'F02/d1', title: 'Scan at 04:00', decision: 'The scan runs at 04:00.', phase: 'F02' }],
          questions: [{ key: 'F02/q1', text: 'Every ERP account too?', phase: 'F02' }],
        },
        'agent:claude',
      ).approval.ref;
    } finally {
      ctx.close();
    }
    const before = (await get(ui.port, `/p/${uid}/approvals`)).body;
    expect(before).toContain('<details class="import-preview"><summary>Show what is in it: 2 phases, 2 tasks, 1 decisions, 1 questions</summary>');
    expect(before).toContain('Nightly &lt;b&gt;risk&lt;/b&gt; scan');
    expect((await get(ui.port, `/p/${uid}/phases`)).body).toContain('No phases yet.');

    const c2 = openProject(root);
    try {
      approve(c2, Number(approvalRef.slice(2)), { channel: 'cli-tty', code: 'ABC123', actor: 'cli:user' });
    } finally {
      c2.close();
    }
    const list = (await get(ui.port, `/p/${uid}/phases`)).body;
    // Open phases first; the finished one is behind the "Done" tab.
    expect(list).toMatch(/<strong aria-current="true">Open <span class="n">1<\/span><\/strong>/);
    expect(list).toMatch(/<ul class="phase-list card flush"><li><a class="phase-row in_progress" href="\/p\/[0-9a-f]+\/phases\/P-2">/);
    expect(list).not.toContain('Login hardening');
    expect(list).toContain('<span class="phase-note">decision of a team mate</span>');
    expect(list).toContain(`<a href="/p/${uid}/phases?show=done">Done <span class="n">1</span></a>`);
    expect((await get(ui.port, `/p/${uid}/phases?show=done`)).body).toContain('Login hardening');
    const phase = (await get(ui.port, `/p/${uid}/phases/P-2`)).body;
    expect(phase).toContain('<strong>Waits for:</strong> decision of a team mate');
    expect(phase).toContain('Scan at 04:00');
    expect(phase).toContain('Every ERP account too?');
    expect(phase).toContain('<code>docs/F02.md</code>');
    // Questions: the open one waits on top with its phase; answered ones fold under their phase.
    const questions = (await get(ui.port, `/p/${uid}/questions`)).body;
    expect(questions).toContain('2 waiting for an answer, 0 answered');
    expect(questions).toMatch(/<div class="q-text">Every ERP account too\?<\/div>/);
    expect(questions).toMatch(/<a class="chip" href="\/p\/[0-9a-f]+\/phases\/P-2">F02 · Nightly &lt;b&gt;risk&lt;\/b&gt; scan<\/a>/);
    const overview = (await get(ui.port, `/p/${uid}`)).body;
    expect(overview).toContain('1 of 2 done');
    expect(overview).toContain('approved import');
    expect(overview).not.toContain('not in ProjectBrain yet');
    // A new phase file next to an imported one is pointed out until an agent reports it.
    writeFiles(root, { 'docs/F07-reconciliation.md': '# F07\n' });
    const later = (await get(ui.port, `/p/${uid}/phases`)).body;
    expect(later).toContain('<h3>1 phase file is not in ProjectBrain yet</h3>');
    expect(later).toContain('<span class="ref">F07</span> <code>docs/F07-reconciliation.md</code>');
    expect((await get(ui.port, `/p/${uid}`)).body).toMatch(/<p class="untracked small"><a href="\/p\/[0-9a-f]+\/phases#untracked">1 phase file is not in ProjectBrain yet<\/a><\/p>/);
  });

  it('shows which agents worked here, on the overview and on the project card', async () => {
    const overview = (await get(ui.port, `/p/${uid}`)).body;
    expect(overview).toMatch(/<h2>Agents<\/h2>/);
    expect(overview).toMatch(/<strong>codex<\/strong><span class="seen">(just now|\d+ minutes? ago)<\/span>/);
    expect(overview).toContain('left a handoff note');
    expect(overview).not.toContain('No agent has connected yet');
    expect((await get(ui.port, '/')).body).toMatch(/codex active (just now|\d+ minutes? ago)/);
  });

  it('lists many waiting requests one row each, with the terminal command once', async () => {
    const c = openProject(root);
    try {
      for (const title of ['Use Postgres later', 'Use pnpm', 'Use Vitest']) proposeDecision(c, { title, decision: title }, 'agent:codex');
    } finally {
      c.close();
    }
    const overview = (await get(ui.port, `/p/${uid}`)).body;
    const waiting = overview.slice(overview.indexOf('<h2>Waiting for you</h2>'), overview.indexOf('<h2>Next work</h2>'));
    expect([...waiting.matchAll(/<li>/g)].length).toBe(4);
    // The blocking question stands under the requests with its own place to answer.
    expect([...waiting.matchAll(/<article class="ask blocking"/g)].length).toBe(1);
    expect([...waiting.matchAll(/<code>projectbrain -p shop review<\/code>/g)].length).toBe(1);
    expect(waiting).toContain('In a terminal: <code>projectbrain -p shop review</code>');
  });

  it('tells how to connect an agent when none has', () => {
    const d = tempDir();
    dirs.push(d);
    makeTsApp(d);
    const { ctx } = initProject(d);
    try {
      const body = overviewPage(ctx, { uid: ctx.uid, name: 'fresh', root: d, available: true, cli: 'fresh', pending: 0 }).value;
      expect(body).toContain('No agent has connected yet.');
      expect(body).toContain(`href="/p/${ctx.uid}?connect=1"`);
      expect(body).toContain('Connect an agent');
    } finally {
      ctx.close();
    }
  });

  it('says when a newer ProjectBrain was installed after the dashboard started', async () => {
    let updated = false;
    const later = await startUiServer({ port: 0, home, outdated: () => updated });
    try {
      expect((await get(later.port, '/')).body).not.toContain('update-banner');
      updated = true;
      const b = (await get(later.port, `/p/${uid}`)).body;
      expect(b).toContain('<div class="update-banner" role="status">');
      expect(b).toContain('A newer ProjectBrain was installed.');
      expect((await get(later.port, `/p/${uid}`, { headers: { cookie: 'pb_lang=tr' } })).body).toContain('Daha yeni bir ProjectBrain kuruldu.');
    } finally {
      await later.close();
    }
  });

  it('walks through connecting an agent in a dialog, with the real state of each step and no script', async () => {
    const claudeConfig = join(dirs[0]!, 'claude.json');
    const spelled = root.replace(/\\/g, '/');
    // A second spelling of the same folder exists only where paths ignore case (Windows, macOS).
    const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
    const other = spelled.replace(/[A-Za-z]/, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
    const projects: Record<string, unknown> = { [spelled]: { mcpServers: { projectbrain: { args: ['x', 'mcp', '--root', spelled] } } } };
    if (caseInsensitive) projects[other] = { mcpServers: {} };
    writeFileSync(claudeConfig, JSON.stringify({ projects }));
    const wiz = await startUiServer({ port: 0, home, claudeConfig });
    try {
      const at = async (q: string) => (await get(wiz.port, `/p/${uid}?${q}`)).body;
      const dialog = (b: string) => b.slice(b.indexOf('<dialog class="alert wizard"'), b.indexOf('</dialog>') + 9);

      // Step 1: a form that stays on the dashboard; a fresh wizard suggests Claude Code with the hook.
      let b = await at('connect=1');
      expect(b).toContain('<main class="content" inert>');
      expect(dialog(b)).toContain('<li class="current" aria-current="step">');
      expect(dialog(b)).toContain(`<form method="get" action="/p/${uid}">`);
      expect(dialog(b)).toMatch(/name="claude" value="1" checked/);
      expect(dialog(b)).toMatch(/name="hook" value="1" checked/);
      expect(dialog(b)).not.toMatch(/name="docs" value="1" checked/);
      expect(b).not.toMatch(/<script|\son\w+=/i);
      // Nothing chosen: back to step 1 with a message.
      expect(dialog(await at('connect=2&sel=1'))).toContain('Choose at least one agent.');

      // Step 2: the install command for the choice; documents stay untouched unless chosen.
      b = dialog(await at('connect=2&sel=1&claude=1&hook=1&codex=1'));
      expect(b).toContain('<pre>projectbrain -p shop agents install --claude --codex --hook --no-instructions</pre>');
      expect(b).toContain('SessionStart hook in .claude/settings.local.json');
      expect(b).toContain('not yet');
      expect(b).toContain(`href="/p/${uid}?connect=3&amp;sel=1&amp;claude=1&amp;codex=1&amp;hook=1"`);
      expect(dialog(await at('connect=2&sel=1&claude=1&docs=1'))).toContain('agents install --claude</pre>');
      expect(dialog(await at('connect=2&sel=1&claude=1'))).toContain('agents install --claude --no-instructions</pre>');
      writeFiles(root, { '.claude/settings.local.json': JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: hookCommand('/opt/pb/bin.js') }] }] } }) });
      expect(dialog(await at('connect=2&sel=1&claude=1&hook=1'))).toContain('<li class="ok">');

      // Step 3: Claude Code's own file says which spelling of the path loads the server.
      b = dialog(await at('connect=3&sel=1&claude=1'));
      expect(b).toContain(`Sessions opened as &quot;${spelled}&quot; load ProjectBrain.`);
      if (caseInsensitive) {
        expect(b).toContain(`Sessions opened as &quot;${other}&quot; get no ProjectBrain tools yet.`);
        // One short command that offers to register it, instead of a line to copy per spelling.
        expect(b).toContain('<pre>projectbrain -p shop agents doctor</pre>');
      } else {
        expect(b).not.toContain('get no ProjectBrain tools yet.');
        expect(b).not.toContain('agents doctor</pre>');
      }
      expect(b).not.toContain('claude mcp add');

      // Step 4: waits for the first call, then says who connected.
      b = dialog(await at('connect=4&sel=1&claude=1'));
      expect(b).toContain('No agent has called ProjectBrain yet.');
      const c = openProject(root);
      try {
        recordSession(c, 'agent:claude-code', 'claude-code');
      } finally {
        c.close();
      }
      b = dialog(await at('connect=4&sel=1&claude=1'));
      expect(b).toContain('Connected: claude-code.');
      expect(b).toContain(`<a class="button primary" href="/p/${uid}">Done</a>`);
    } finally {
      await wiz.close();
    }
  });

  it('shows a getting-started checklist until every step is done, each with its command or page', async () => {
    let overview = (await get(ui.port, `/p/${uid}`)).body;
    const start = () => overview.slice(overview.indexOf('<section class="card start"'), overview.indexOf('</section>', overview.indexOf('<section class="card start"')));
    expect(overview).toContain('<section class="card start"');
    // The fixture has a task and two waiting proposals, but no agent session, context or approval yet.
    expect(start()).toContain('1 of 4 steps done');
    expect(start()).toContain(`href="/p/${uid}?connect=1"`);
    expect(start()).toContain(`href="/p/${uid}/savings"`);
    expect(start()).toContain(`href="/p/${uid}/approvals"`);
    expect([...start().matchAll(/<li class="done">/g)].length).toBe(1);

    const c = openProject(root);
    try {
      recordSession(c, 'agent:claude-code', 'claude-code');
      recordContextDelivery(c, 'agent:claude-code', getContext(c, {}));
      const a = listApprovals(c, ['pending']).find((x) => x.target.startsWith('D-'));
      if (!a) throw new Error('no decision request');
      expect(approve(c, Number(a.ref.slice(2)), { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' }).status).toBe('approved');
    } finally {
      c.close();
    }
    overview = (await get(ui.port, `/p/${uid}`)).body;
    expect(overview).not.toContain('<section class="card start"');
    expect(overview).not.toContain('Getting started');
  });

  it('refreshes live only when asked, and stays live from page to page in this browser', async () => {
    const off = await get(ui.port, `/p/${uid}/memory?status=all`);
    expect(off.body).not.toContain('http-equiv="refresh"');
    // The toggle is a settings link that comes back to this page.
    const toggle = `/settings?live=1&back=${encodeURIComponent(`/p/${uid}/memory?status=all`)}`;
    expect(off.body).toContain(`<a class="live" href="${toggle.replace(/&/g, '&amp;')}"`);
    const set = await get(ui.port, toggle);
    expect(set.status).toBe(303);
    expect(set.headers.location).toBe(`/p/${uid}/memory?status=all`);
    const cookie = String((set.headers['set-cookie'] as string[])[0]).split(';')[0]!;
    expect(cookie).toBe('pb_live=1');

    // Live on every page now, not only the one where it was turned on.
    for (const path of [`/p/${uid}/memory?status=all`, `/p/${uid}/approvals`, `/p/${uid}/tasks`, '/']) {
      const on = await get(ui.port, path, { headers: { cookie } });
      expect(on.body).toMatch(/<a class="live on" href="\/settings\?live=0&amp;back=/);
      // One script, let in by a nonce of this response; without scripts the page still reloads.
      const nonce = /<script src="\/live\.js" nonce="([\w-]{20,})" defer><\/script>/.exec(on.body)?.[1];
      expect(on.body.match(/<script/gi)).toHaveLength(1);
      expect(on.body).not.toMatch(/\son\w+=/i);
      expect(on.body).toContain('<noscript><meta http-equiv="refresh" content="10"></noscript>');
      expect(on.headers['content-security-policy']).toBe(`${off.headers['content-security-policy']}; script-src 'nonce-${nonce}'; connect-src 'self'`);
      expect((await get(ui.port, path, { headers: { cookie } })).body).not.toContain(nonce);
    }
    expect(off.headers['content-security-policy']).not.toContain('script-src');
    // Settings is a form, so it never updates under the person's hands.
    expect((await get(ui.port, '/settings', { headers: { cookie } })).body).not.toMatch(/<script|http-equiv="refresh"/);
    // A one-time message is not repeated by the toggle.
    expect((await get(ui.port, `/p/${uid}/approvals?done=A-1%20approved`, { headers: { cookie } })).body).toContain(
      `href="/settings?live=0&amp;back=${encodeURIComponent(`/p/${uid}/approvals`)}"`,
    );
    // Turning it off forgets the cookie.
    const unset = await get(ui.port, `/settings?live=0&back=/`, { headers: { cookie } });
    expect(String((unset.headers['set-cookie'] as string[])[0])).toContain('pb_live=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  });

  it('tells an open live page at once when a record changes, and other sites nothing', async () => {
    expect((await get(ui.port, '/live', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await get(ui.port, '/live', { host: 'evil.example' })).status).toBe(403);
    const script = await get(ui.port, '/live.js');
    expect(script.headers['content-type']).toContain('text/javascript');
    expect(() => new Function(script.body)).not.toThrow();

    let heard = '';
    const req = request({ host: '127.0.0.1', port: ui.port, path: '/live', headers: { host: `127.0.0.1:${ui.port}` } });
    const opened = new Promise<void>((resolve, reject) => {
      req.on('error', reject);
      req.on('response', (res) => {
        expect(res.headers['content-type']).toContain('text/event-stream');
        res.setEncoding('utf8');
        res.on('error', () => undefined);
        res.on('data', (c: string) => {
          heard += c;
          resolve();
        });
      });
    });
    req.end();
    await opened;
    try {
      // Looking at pages is no change.
      await get(ui.port, `/p/${uid}/tasks`);
      await new Promise((r) => setTimeout(r, 1600));
      expect(heard).not.toContain('event: change');
      const ctx = openProject(root);
      addTask(ctx, { title: 'Arrives while the page is open' }, 'agent:codex');
      ctx.close();
      await vi.waitFor(() => expect(heard).toContain('event: change'), { timeout: 5000 });
    } finally {
      req.on('error', () => undefined);
      req.destroy();
    }
    expect((await get(ui.port, `/p/${uid}/tasks`)).body).toMatch(/<a class="task"[^>]* data-key="T-\d+"/);
  });

  it('writes times of the last 24 hours as how long ago, older ones as a date and time', () => {
    const now = Date.parse('2026-12-18T12:00:00Z');
    expect(ago('2026-12-18T11:59:30Z', now)).toBe('just now');
    expect(ago('2026-12-18T11:59:00Z', now)).toBe('1 minute ago');
    expect(ago('2026-12-18T09:00:00Z', now)).toBe('3 hours ago');
    expect(ago('2026-12-17T12:00:01Z', now)).toBe('23 hours ago');
    expect(ago('2026-12-17T12:00:00Z', now)).toBe(when('2026-12-17T12:00:00Z'));
    expect(ago('2026-11-01T12:00:00Z', now)).toBe(when('2026-11-01T12:00:00Z'));
  });

  it('folds the agent instruction files away on the memory page', async () => {
    const body = (await get(ui.port, `/p/${uid}/memory`)).body;
    expect(body).toMatch(/<details class="card"><summary>Agent instruction files \(3\)/);
    const table = body.slice(0, body.indexOf('<details'));
    expect(table).not.toContain('CLAUDE.md');
  });

  it('shows token use: what ProjectBrain gave agents, and calls the saving an estimate', async () => {
    let overview = (await get(ui.port, `/p/${uid}`)).body;
    expect(overview).toContain('<div class="board work">');
    expect(overview).toContain('Tokens given to agents</h2>');
    let details = (await get(ui.port, `/p/${uid}/savings`)).body;
    expect(details).toContain('Not measured yet. From now on each answer to an agent and each session-start text is counted.');
    // The fixture's 18 KB README reaches the context only as a title, so it saves nothing.
    expect(details).toMatch(/Right now one full context is about [\d,]+ tokens and stands in for no file\./);

    const ctx = openProject(root);
    try {
      // A row written by a server from before the honest method: kept, not counted.
      ctx.conn.sqlite
        .prepare("INSERT INTO context_deliveries (project_id, actor, task_ref, delivered_tokens, equivalent_tokens, source_files, created_at) VALUES (?, 'agent:codex', NULL, 700, 26000, 17, '2026-12-18T23:00:00.000Z')")
        .run(ctx.projectId);
      recordContextDelivery(ctx, 'agent:claude-code', getContext(ctx, {}));
      recordContextDelivery(ctx, 'agent:codex', getContext(ctx, {}));
      recordBriefDelivery(ctx, 'ProjectBrain: shared project memory for shop.\n');
      expect(tokenSavings(ctx).savedTokens).toBe(0);
    } finally {
      ctx.close();
    }
    overview = (await get(ui.port, `/p/${uid}`)).body;
    expect(overview).toMatch(/<strong class="tile-number">~[\d,.]+K?<\/strong><span class="tile-note">given to agents so far/);
    expect(overview).not.toContain('26,000');

    details = (await get(ui.port, `/p/${uid}/savings`)).body;
    expect(details).toContain('tokens, in 2 contexts and 1 session start');
    expect(details).toContain('no context has stood in for a file yet');
    expect(details).toContain('1 earlier measurement used older rules that counted too much. It is kept but not counted.');
    expect(details).toMatch(/Last measured .+; counted since .+\./);
    expect(details).not.toContain('26,000');
    expect(details).toContain('How it is measured');
    expect(details).toContain('about 4 characters per token');
    expect(details).toContain('a README whose title was shown');
    expect(details).toContain('this is an estimate and not a measurement');
    expect(details).toMatch(/adds about [\d,]+ tokens per session/);
    expect(details).toContain('<td>codex</td>');
    expect(details).toContain('<td>claude-code</td>');
    expect(details).toContain('<td>Session start</td>');
    expect((await get(ui.port, '/')).body).not.toMatch(/token saving/);

    // A project whose manifest the context carries in full does save, and says which file.
    const big = join(dirs[0]!, 'big');
    mkdirSync(big);
    makeTsApp(big);
    writeFiles(big, {
      'package.json': JSON.stringify({ name: 'big', description: 'd'.repeat(20_000), scripts: { dev: 'next dev' }, dependencies: { next: '16.0.0', react: '19.0.0' }, devDependencies: { typescript: '^5.9.0' } }),
    });
    const b = initProject(big).ctx;
    let saved: number;
    let bigUid: string;
    try {
      bigUid = b.uid;
      registerProject({ uid: b.uid, name: b.projectName, root: b.root }, home);
      recordContextDelivery(b, 'agent:claude-code', getContext(b, {}));
      saved = tokenSavings(b).savedTokens;
      expect(saved).toBeGreaterThan(0);
    } finally {
      b.close();
    }
    const bigView = (await get(ui.port, `/p/${bigUid}/savings`)).body;
    expect(bigView).toContain(saved.toLocaleString('en-US'));
    expect(bigView).toContain('tokens of files the context can stand in for');
    expect(bigView).toMatch(/Estimated saving about [\d,]+, because it can stand in for: <code>package\.json<\/code>/);
    expect((await get(ui.port, '/')).body).toMatch(/<strong>\d+%<\/strong> estimated token saving/);
  });

  it('changes nothing while someone looks', async () => {
    writeFiles(root, { 'package.json': JSON.stringify({ name: 'shop', dependencies: { express: '5.0.0' } }) });
    const events = () => {
      const c = openProject(root);
      try {
        return listEvents(c, { limit: 1000 });
      } finally {
        c.close();
      }
    };
    const deliveries = () => {
      const c = openProject(root);
      try {
        return tokenSavings(c).deliveries;
      } finally {
        c.close();
      }
    };
    const before = events();
    for (const page of pages) await get(ui.port, `/p/${uid}${page}`);
    await get(ui.port, '/');
    expect(events()).toEqual(before);
    // Looking at the savings preview is not an agent using the context.
    expect(deliveries()).toBe(0);
  });

  it('refuses other methods, foreign Host headers and unknown pages', async () => {
    const post = await get(ui.port, `/p/${uid}/approvals`, { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.allow).toBe('GET, HEAD');
    expect((await get(ui.port, '/', { host: `evil.example:${ui.port}` })).status).toBe(403);
    expect((await get(ui.port, '/', { host: `localhost:${ui.port}` })).status).toBe(200);
    expect((await get(ui.port, '/p/ffffffffffffffffffffffffffffffff')).status).toBe(404);
    expect((await get(ui.port, `/p/${uid}/nothing`)).status).toBe(404);
    expect((await get(ui.port, `/p/${uid}/tasks/T-99`)).status).toBe(404);
    const head = await get(ui.port, '/', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.body).toBe('');
  });

  it('shows a project whose database is gone and how to forget it', async () => {
    removeDir(join(root, '.projectbrain'));
    const r = await get(ui.port, `/p/${uid}`);
    expect(r.status).toBe(404);
    expect(r.body).toContain(`projectbrain projects forget ${uid.slice(0, 8)}`);
    expect((await get(ui.port, '/')).body).toContain('missing');
  });

  it('speaks Turkish when the browser or the settings ask for it, and English otherwise', async () => {
    const english = (await get(ui.port, `/p/${uid}`)).body;
    expect(english).toContain('<html lang="en" data-theme="auto">');
    expect(english).toContain('Current work');

    // The browser's languages.
    const byHeader = (await get(ui.port, `/p/${uid}`, { headers: { 'accept-language': 'tr-TR,tr;q=0.9,en;q=0.8' } })).body;
    expect(byHeader).toContain('<html lang="tr"');
    expect(byHeader).toMatch(/>Genel bakış<.*>Görevler<.*>Bilgi<.*>Etkinlik</s);
    expect(byHeader).toContain('Süren işler');
    expect(byHeader).toContain('Salt okunur görünüm');
    expect(byHeader).not.toContain('Current work');
    // Stored text is shown as written, never translated.
    expect(byHeader).toContain('Which payment provider?');
    expect((await get(ui.port, `/p/${uid}`, { headers: { 'accept-language': 'nl-NL,sv;q=0.8' } })).body).toContain('<html lang="en"');
    expect((await get(ui.port, `/p/${uid}`, { headers: { 'accept-language': 'de-DE,fr;q=0.8' } })).body).toContain('<html lang="de"');
    // Punctuation the page puts between texts follows the language too.
    expect((await get(ui.port, `/p/${uid}/tasks`, { headers: { cookie: 'pb_lang=zh' } })).body).toMatch(/。<\/span>/);
    expect((await get(ui.port, `/p/${uid}`, { headers: { cookie: 'pb_lang=de' } })).body).toMatch(/<span class="tl-line"><strong>[^<]+:<\/strong>/);

    // The machine's settings beat the browser's languages; a browser's own choice beats both.
    updateSetting('language', 'tr', home);
    expect((await get(ui.port, '/')).body).toContain('Her proje kendi belleğini');
    expect((await get(ui.port, '/', { headers: { cookie: 'pb_lang=en' } })).body).toContain('Each project keeps its own memory');
    expect((await get(ui.port, '/', { headers: { cookie: 'pb_lang=xx' } })).body).toContain('<html lang="tr"');

    // Every Turkish page renders, with a status label in Turkish.
    for (const page of pages) {
      const r = await get(ui.port, `/p/${uid}${page}`);
      expect(r.status, page).toBe(200);
      expect(r.body, page).toContain('<html lang="tr"');
      expect(r.body, page).not.toMatch(/&amp;(lt|gt|amp|quot);/);
    }
    expect((await get(ui.port, `/p/${uid}/decisions`)).body).toContain('<span class="pill proposed">önerildi</span>');
  });

  it('remembers a language and a theme in this browser, and only goes back to its own pages', async () => {
    const set = await get(ui.port, `/settings?lang=tr&theme=light&back=${encodeURIComponent(`/p/${uid}/tasks`)}`);
    expect(set.status).toBe(303);
    expect(set.headers.location).toBe(`/p/${uid}/tasks`);
    const cookies = set.headers['set-cookie'] as string[];
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toMatch(/^pb_lang=tr; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
    expect(cookies[1]).toMatch(/^pb_theme=light; HttpOnly; SameSite=Strict; Path=\//);
    const page = (await get(ui.port, `/p/${uid}/tasks`, { headers: { cookie: 'pb_lang=tr; pb_theme=light' } })).body;
    expect(page).toContain('<html lang="tr" data-theme="light">');

    for (const back of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'javascript:alert(1)', '/p/x y']) {
      expect((await get(ui.port, `/settings?lang=en&back=${encodeURIComponent(back)}`)).headers.location, back).toBe('/');
    }
    expect(safeBack(null)).toBe('/');
    expect(safeBack('/p/abc?status=all')).toBe('/p/abc?status=all');
    // Unknown values set nothing.
    const bad = await get(ui.port, '/settings?lang=xx&theme=neon&back=/');
    expect(bad.headers['set-cookie']).toBeUndefined();
    // From the settings page itself, a choice stays on the settings page.
    expect((await get(ui.port, '/settings?theme=dark&stay=1&back=/')).headers.location).toBe('/settings?back=%2F');

    const settings = (await get(ui.port, '/settings?back=/', { headers: { cookie: 'pb_theme=dark' } })).body;
    expect(settings).toContain('<h1>Settings</h1>');
    expect(settings).toMatch(/<strong>Dark<\/strong> <span class="muted small">\(current\)<\/span>/);
    expect(settings).toContain('Türkçe');
    // The language is chosen in Settings only; the sidebar has no language switch.
    const overview = (await get(ui.port, `/p/${uid}/rules`)).body;
    expect(overview).not.toContain('/settings?lang=');
    expect(overview).toContain(`href="/settings?back=%2Fp%2F${uid}%2Frules"`);
    // The rest of Settings is one page per subject, chosen in the menu on the left.
    const section = async (name: string) => (await get(ui.port, `/settings?section=${name}`)).body;
    expect(settings).toContain('href="/settings?section=dashboard&amp;back=%2F"');
    expect(settings).not.toContain(`PID ${process.pid}`);
    const dashboard = await section('dashboard');
    expect(dashboard).toContain('read-only');
    expect(dashboard).toContain(`PID ${process.pid}`);
    expect(await section('agents')).toContain('Active services');
    expect(await section('files')).toContain(home);
    expect(await section('nonsense')).toContain('<h2>Appearance</h2>');
    // Each project's database: where it is, what is in it, and its record language (English until set).
    const projects = await section('projects');
    expect(projects).toContain(join(root, '.projectbrain', 'brain.db'));
    expect(projects).toMatch(/\d+ migrations/);
    expect(projects).toMatch(/<b>\d+<\/b> <span>steps<\/span>/);
    expect(projects).toContain('<b>1</b> <span>tasks</span>');
    expect(projects).toContain('Every single thing that happened');
    expect(projects).toContain('<dt>Record language</dt><dd>English (default)</dd>');
    const ctx = openProject(root);
    try {
      setRecordLanguage(ctx, 'tr', 'cli:user');
    } finally {
      ctx.close();
    }
    const after = (await get(ui.port, '/settings?section=projects')).body;
    expect(after).toContain('<dd>Turkish (tr)</dd>');
    expect(after).toContain('projectbrain language tr');
  });

  it('changes the color of the dashboard: per browser, or for all of them with the setting', async () => {
    const sheet = async (body: string) => (await get(ui.port, /<link rel="stylesheet" href="([^"]+)">/.exec(body)![1]!)).body;
    const pine = (await get(ui.port, '/settings?back=/')).body;
    expect(pine).toMatch(/<strong>Pine<\/strong> <span class="muted small">\(current\)<\/span>/);
    expect(pine).toContain('/settings?color=petrol&amp;stay=1&amp;back=%2F');
    expect(await sheet(pine)).toContain('#103128');

    expect((await get(ui.port, '/settings?color=petrol&back=/')).headers['set-cookie']).toEqual([expect.stringMatching(/^pb_color=petrol; HttpOnly; SameSite=Strict; Path=\//)]);
    expect((await get(ui.port, '/settings?color=neon&back=/')).headers['set-cookie']).toBeUndefined();
    const petrol = (await get(ui.port, `/p/${uid}`, { headers: { cookie: 'pb_color=petrol' } })).body;
    expect(petrol).toContain('href="/style.css?color=petrol"');
    expect(await sheet(petrol)).toContain('.tone-pine { background');

    updateSetting('color', 'plum', home);
    try {
      expect((await get(ui.port, `/p/${uid}`)).body).toContain('href="/style.css?color=plum"');
      expect((await get(ui.port, `/p/${uid}`, { headers: { cookie: 'pb_color=pine' } })).body).toContain('href="/style.css"');
    } finally {
      updateSetting('color', null, home);
    }
    // Nothing but a known color is made; anything else gets the stylesheet as it is.
    expect((await get(ui.port, '/style.css?color=x')).body).toBe((await get(ui.port, '/style.css')).body);
  });

  it('forces the theme with data-theme and otherwise follows the system', async () => {
    const css = (await get(ui.port, '/style.css')).body;
    expect(css).toContain(':root:not([data-theme="light"])');
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toContain('@media (min-width: 1500px)');
    // Icons are inline SVG: no scripts, no style attributes, hidden from screen readers. Only the
    // activity map, whose days are links, is read out under a name.
    const page = (await get(ui.port, `/p/${uid}`, { headers: { cookie: 'pb_theme=dark' } })).body;
    const svgs = [...page.matchAll(/<svg[\s\S]*?<\/svg>/g)].map((x) => x[0]);
    expect(svgs.length).toBeGreaterThan(8);
    for (const svg of svgs) {
      expect(svg).toMatch(/^<svg [^>]*(aria-hidden="true"|role="group" aria-label="[^"]+")/);
      expect(svg).not.toMatch(/style=|<script|\son\w+=/i);
    }
    // One theme button that switches to the other theme.
    expect(page).toMatch(/<a class="theme-toggle " href="\/settings\?theme=light&amp;back=[^"]*" title="Switch to the light theme"/);
    expect(page).not.toContain('/settings?theme=dark&amp;');
    const light = (await get(ui.port, `/p/${uid}`, { headers: { cookie: 'pb_theme=light' } })).body;
    expect(light).toMatch(/<a class="theme-toggle " href="\/settings\?theme=dark&amp;back=/);
    // Following the system, both links are there and the stylesheet shows the right one.
    const auto = (await get(ui.port, `/p/${uid}`)).body;
    expect(auto).toContain('class="theme-toggle sys-light"');
    expect(auto).toContain('class="theme-toggle sys-dark"');
    expect(css).toContain('.rail-foot a.theme-toggle.sys-dark { display: none; }');
  });

  it('lists projects with a stable avatar class and no inline styles', async () => {
    const first = (await get(ui.port, `/p/${uid}`)).body;
    const rail = /<span class="av (av[0-7]) rail" aria-hidden="true">S<\/span>/.exec(first);
    const menu = /<span class="av (av[0-7]) md" aria-hidden="true">S<\/span>/.exec(first);
    expect(rail?.[1]).toBeDefined();
    expect(menu?.[1]).toBe(rail?.[1]); // same project, same colour in the rail and the menu
    expect(first).toMatch(/<a href="\/p\/[0-9a-f]+" class="current " title="shop" aria-label="shop \(\d+ waiting for you\)" aria-current="page">/);
    expect(first).not.toMatch(/\sstyle=/);
    const again = (await get(ui.port, '/')).body;
    expect(again).toContain(`class="av ${rail![1]} lg"`);
    const css = (await get(ui.port, '/style.css')).body;
    for (let i = 0; i < 8; i++) expect(css).toContain(`.av${i} {`);
  });

  it('shows 10 cards per column, loads more on request and filters without scripts', async () => {
    const ctx = openProject(root);
    try {
      for (let i = 1; i <= 24; i++) addTask(ctx, { title: i % 4 === 0 ? `Billing task ${i}` : `Other task ${i}`, status: 'ready' }, 'agent:codex');
    } finally {
      ctx.close();
    }
    const cardsIn = (body: string, status: string) => {
      const col = body.split(`<section class="col ${status}" id="col-${status}">`)[1]!.split('</section>')[0]!;
      return (col.match(/<a class="task"/g) ?? []).length;
    };
    const board = (await get(ui.port, `/p/${uid}/tasks`)).body;
    expect(cardsIn(board, 'ready')).toBe(10);
    expect(board).toContain('<span class="count" title="10 of 25 shown">25</span>');
    // "Load more" asks for 10 more and jumps to the first new card.
    expect(board).toContain(`<a class="col-more" href="/p/${uid}/tasks?ready=20#ready-11">Load 10 more (15 left)</a>`);
    const more = (await get(ui.port, `/p/${uid}/tasks?ready=20`)).body;
    expect(cardsIn(more, 'ready')).toBe(20);
    expect(more).toContain('id="ready-11"');
    expect(more).toContain(`href="/p/${uid}/tasks?ready=30#ready-21">Load 5 more (5 left)</a>`);
    expect(cardsIn((await get(ui.port, `/p/${uid}/tasks?ready=30`)).body, 'ready')).toBe(25);

    // The filter is a GET form; it keeps its values, counts the matches and offers to clear.
    expect(board).toContain(`<form class="filters" method="get" action="/p/${uid}/tasks" role="search">`);
    const billing = (await get(ui.port, `/p/${uid}/tasks?q=billing`)).body;
    expect(cardsIn(billing, 'ready')).toBe(6);
    expect(billing).toContain('value="billing"');
    expect(billing).toContain('6 of 25 tasks match');
    expect(billing).toContain(`<a class="chip-x" href="/p/${uid}/tasks" title="Remove this filter">“billing”`);
    expect((await get(ui.port, `/p/${uid}/tasks?q=billing&review=1`)).body).toContain(`<a class="clear" href="/p/${uid}/tasks">`);
    expect(cardsIn((await get(ui.port, `/p/${uid}/tasks?q=T-3`)).body, 'ready')).toBe(1);
    expect((await get(ui.port, `/p/${uid}/tasks?q=zzqq`)).body).toContain('No task matches');
    // Values the page did not offer are ignored, not echoed or refused.
    const odd = await get(ui.port, `/p/${uid}/tasks?phase=P-99&by=${encodeURIComponent('<x>')}&ready=abc&review=yes`);
    expect(odd.status).toBe(200);
    expect(cardsIn(odd.body, 'ready')).toBe(10);
    expect(odd.body).not.toContain('&lt;x&gt;');
    expect((await get(ui.port, `/p/${uid}/tasks`, { headers: { cookie: 'pb_lang=tr' } })).body).toContain('10 tane daha yükle (15 kaldı)');
  });

  it('shows long lists a page at a time, with filters that open on demand', async () => {
    const ctx = openProject(root);
    try {
      for (let i = 2; i <= 60; i += 1) proposeDecision(ctx, { title: `Choice <i>${i}</i>`, decision: `Do ${i}` }, i % 2 ? 'agent:codex' : 'agent:cursor');
    } finally {
      ctx.close();
    }
    const at = async (q = '') => (await get(ui.port, `/p/${uid}/decisions${q}`)).body;
    const rows = (body: string) => (body.match(/<tr id="D-/g) ?? []).length;
    const first = await at();
    expect(rows(first)).toBe(25);
    expect(first).toContain('1–25 of 60');
    expect(first).toContain('Choice &lt;i&gt;60&lt;/i&gt;');
    expect(first).toContain(`<a class="cell-title" href="/p/${uid}/decisions/D-60">`);
    // Search is always there; the other filters are folded behind one button.
    expect(first).toMatch(/<details class="more-filters"><summary>/);
    expect(first).toContain(`<a href="/p/${uid}/decisions?size=100">100</a>`);
    expect(first).toContain(`<a href="/p/${uid}/decisions?page=2">2</a>`);
    expect(rows(await at('?page=3'))).toBe(10);
    expect(rows(await at('?size=100'))).toBe(60);
    // Filters keep the page size, start at page 1 again and can be taken off one by one.
    const some = await at('?size=50&by=agent%3Acursor&q=choice');
    expect(rows(some)).toBe(30);
    expect(some).toContain('<span class="count">1</span>');
    expect(some).toContain(`<a class="chip-x" href="/p/${uid}/decisions?q=choice&amp;size=50" title="Remove this filter">By: cursor`);
    expect(some).toContain('<input type="hidden" name="size" value="50">');
    expect(await at('?q=nothing-like-this')).toContain('Nothing matches these filters.');
    // Values the page did not offer are ignored.
    const odd = await at('?size=9999&page=-4&status=<x>&by=nobody');
    expect(rows(odd)).toBe(25);
    expect(odd).not.toContain('&lt;x&gt;');
  });

  it('gives every record its own page, and says what a page is for', async () => {
    const ctx = openProject(root);
    try {
      proposeRule(ctx, { text: 'Test everything', severity: 'mandatory' }, 'agent:codex');
      proposeMemory(ctx, { kind: 'fact', summary: 'Uses <b>pnpm</b>' }, 'agent:codex');
    } finally {
      ctx.close();
    }
    const memory = (await get(ui.port, `/p/${uid}/memory`)).body;
    const m = /\/memory\/(M-\d+)">Uses &lt;b&gt;pnpm/.exec(memory)?.[1];
    for (const [path, text] of [['decisions/D-1', 'Store data in a local file'], ['rules/R-1', 'every agent gets this rule'], [`memory/${m}`, 'Uses &lt;b&gt;pnpm&lt;/b&gt;'], ['questions/Q-1', 'Which payment provider?'], ['notes/H-1', 'Cart done, payment missing']] as const) {
      const r = await get(ui.port, `/p/${uid}/${path}`);
      expect(r.status, path).toBe(200);
      expect(r.body, path).toContain(text);
    }
    for (const path of ['decisions/D-99', 'rules/R-99', 'memory/M-99', 'questions/Q-99', 'notes/H-99', 'decisions/R-1']) expect((await get(ui.port, `/p/${uid}/${path}`)).status, path).toBe(404);
    expect((await get(ui.port, `/p/${uid}/notes`)).body).toContain('An agent forgets everything when its session ends.');
    expect(memory).toContain('What agents already know about this project');
  });

  it('filters the journal by kind, person and day, and draws the last days', async () => {
    const body = (await get(ui.port, `/p/${uid}/journal`)).body;
    expect(body).toContain('<h2 class="day-title">Today</h2>');
    expect(body).toContain('Steps per day, last 30 days');
    const tasks = (await get(ui.port, `/p/${uid}/journal?kind=tasks`)).body;
    expect(tasks).toContain('<code>task.created</code>');
    expect(tasks).not.toContain('<code>decision.proposed</code>');
    expect((await get(ui.port, `/p/${uid}/journal?from=2999-01-01`)).body).toContain('Nothing matches these filters.');
    // A day that is not a date is ignored.
    expect((await get(ui.port, `/p/${uid}/journal?from=yesterday`)).body).toContain('<code>task.created</code>');
  });

  it('shows what is proven instead of a percentage', async () => {
    const ctx = openProject(root);
    try {
      const t = addTask(ctx, { title: 'Refunds', acceptanceCriteria: ['a', 'b', 'c'], status: 'ready' }, 'agent:codex');
      moveTask(ctx, 2, 'in_progress', t.version, 'agent:codex');
    } finally {
      ctx.close();
    }
    const card = async () => (await get(ui.port, `/p/${uid}/tasks`)).body.split('href="' + `/p/${uid}/tasks/T-2"`)[1]!.split('</a>')[0]!;
    expect(await card()).toContain('no evidence yet for 3 criteria');
    expect(await card()).toMatch(/Last step: [^<]+, just now/);
    const c2 = openProject(root);
    try {
      submitEvidence(c2, 2, { kind: 'test', summary: 'a is tested', criteria: [1] }, 'agent:codex');
    } finally {
      c2.close();
    }
    expect(await card()).toContain('evidence for 1 of 3 criteria');
    expect(await card()).toContain('<i class="on"></i><i class=""></i><i class=""></i>');
    expect((await get(ui.port, `/p/${uid}/tasks/T-2`)).body).toMatch(/<li class="here in_progress" aria-current="step">/);
  });

  it('tells what happened since the last visit, from a cookie of this browser', async () => {
    const now = Date.parse('2026-12-18T12:00:00Z');
    expect(nextVisit(null, now)).toEqual({ since: null, cookie: `0.${now}` });
    // Looking again soon is still the same visit; much later, the last look becomes the last visit.
    expect(nextVisit(`0.${now}`, now + 60_000)).toEqual({ since: null, cookie: `0.${now + 60_000}` });
    expect(nextVisit(`0.${now}`, now + 3_600_000)).toEqual({ since: new Date(now).toISOString(), cookie: `${now}.${now + 3_600_000}` });
    for (const odd of ['x', '1.2.3', `${now * 2}.${now * 3}`, '9'.repeat(40)]) expect(nextVisit(odd, now).since, odd).toBeNull();

    const first = await get(ui.port, `/p/${uid}`);
    expect(first.body).toContain('In the last 24 hours');
    expect((first.headers['set-cookie'] as string[])[0] ?? first.headers['set-cookie']).toMatch(/^pb_seen_[0-9a-f]{8}=0\.\d+; HttpOnly; SameSite=Strict; Path=\//);
    const back = await get(ui.port, `/p/${uid}`, { headers: { cookie: `pb_seen_${uid.slice(0, 8)}=0.${Date.now() - 7_200_000}` } });
    expect(back.body).toContain('While you were away (last visit 2 hours ago)');
    expect((await get(ui.port, `/p/${uid}/tasks`)).headers['set-cookie']).toBeUndefined();
  });

  it('searches the project without scripts and escapes what it finds', async () => {
    const ctx = openProject(root);
    try {
      addTask(ctx, { title: 'Pay with <b>cards</b>', acceptanceCriteria: ['payment works'] }, 'agent:codex');
    } finally {
      ctx.close();
    }
    const overview = (await get(ui.port, `/p/${uid}`)).body;
    expect(overview).toContain(`<form class="search" method="get" action="/p/${uid}/search" role="search">`);
    const r = await get(ui.port, `/p/${uid}/search?q=payment`);
    expect(r.status).toBe(200);
    expect(r.headers['content-security-policy']).toContain("form-action 'self'");
    expect(r.body).toContain('value="payment"');
    expect(r.body).toContain(`href="/p/${uid}/questions/Q-1"`);
    expect(r.body).toContain(`href="/p/${uid}/notes/H-1"`);
    expect(r.body).toContain('<mark>');
    expect(r.body).toContain('Pay with &lt;b&gt;cards&lt;/b&gt;');
    expect(r.body).not.toContain('<b>cards</b>');
    expect((await get(ui.port, `/p/${uid}/questions`)).body).toContain('id="Q-1"');
    expect((await get(ui.port, `/p/${uid}/search?q=${encodeURIComponent('"><script>x')}`)).body).not.toContain('<script>x');
    expect((await get(ui.port, `/p/${uid}/search?q=zzqqxx`)).body).toContain('Nothing found for “zzqqxx”.');
    expect((await get(ui.port, `/p/${uid}/search`)).body).toContain('Words of three letters or more count.');
    expect((await get(ui.port, `/p/${uid}/search?q=${'a'.repeat(5000)}`)).status).toBe(200);
    // Still read-only: a search is a GET, and a POST is refused.
    expect((await get(ui.port, `/p/${uid}/search?q=payment`, { method: 'POST' })).status).toBe(405);
  });

  it('has every message in every language', () => {
    const shape = (o: unknown): unknown =>
      o && typeof o === 'object' && !(o.constructor && o.constructor.name === 'Html') ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, shape(v)])) : typeof o;
    for (const language of LANGUAGES) expect(shape(CATALOGS[language]), language).toEqual(shape(CATALOGS.en));
  });
});

describe('approving in the dashboard', () => {
  let dir: string;
  let home: string;
  let root: string;
  let uid: string;
  let ui: Awaited<ReturnType<typeof startUiServer>>;
  const token = 'sign-in-token-for-tests';

  function send(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Res> {
    return new Promise((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: { host: `127.0.0.1:${port}`, ...opts.headers } },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        },
      );
      req.on('error', reject);
      req.end(opts.body);
    });
  }

  beforeEach(async () => {
    dir = tempDir();
    home = join(dir, 'home');
    root = join(dir, 'shop');
    mkdirSync(root);
    makeTsApp(root);
    const { ctx } = initProject(root);
    try {
      uid = ctx.uid;
      proposeDecision(ctx, { title: 'Use SQLite', decision: 'Store data in a local file' }, 'agent:codex');
      proposeDecision(ctx, { title: 'Use Mongo', decision: 'No' }, 'agent:codex');
      proposeRule(ctx, { text: 'Never log card numbers', severity: 'mandatory' }, 'agent:codex');
      registerProject({ uid: ctx.uid, name: ctx.projectName, root: ctx.root }, home);
    } finally {
      ctx.close();
    }
    ui = await startUiServer({
      port: 0,
      home,
      approvals: {
        signInToken: token,
        approve: (c, id, code, shown) => approveShown(c, id, { channel: 'ui-session', code, actor: 'ui:user' }, shown),
        reject: (c, id, reason, code) => reject(c, id, reason, { channel: 'ui-session', code, actor: 'ui:user' }),
      },
    });
  });
  afterEach(async () => {
    await ui.close();
    removeDir(dir);
  });

  const signIn = async () => {
    const r = await send(ui.port, `/session/${token}`);
    expect(r.status).toBe(303);
    const setCookie = String(r.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly; SameSite=Strict; Path=\//);
    return setCookie.split(';')[0]!;
  };

  const challengeOf = (body: string) => /name="challenge" value="([^"]+)"/.exec(body)![1]!;
  /** What the approve button of an open dialog sends. */
  const dialogFields = (body: string): Array<[string, string]> => {
    const dialog = body.slice(body.indexOf('<dialog'), body.indexOf('</dialog>'));
    return [['challenge', challengeOf(dialog)], ...[...dialog.matchAll(/type="hidden" name="ref" value="([^"]+)"/g)].map((x): [string, string] => ['ref', x[1]!]), ['approve', 'selected']];
  };
  const page = async (cookie: string) => (await send(ui.port, `/p/${uid}/approvals`, { headers: { cookie } })).body;

  const post = (cookie: string | null, fields: Array<[string, string]>, origin: string | null = `http://127.0.0.1:${ui.port}`) =>
    send(ui.port, `/p/${uid}/approvals`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(cookie ? { cookie } : {}),
        ...(origin ? { origin } : {}),
      },
      body: new URLSearchParams(fields).toString(),
    });
  const location = (r: Res) => decodeURIComponent(String(r.headers.location));

  const decision = (ref: string) => {
    const c = openProject(root);
    try {
      return listApprovals(c, ['pending', 'approved', 'rejected']).find((a) => a.target === ref)!;
    } finally {
      c.close();
    }
  };

  describe('notice of a new version', () => {
    /** A dashboard whose npm answers `latest`; `asked` counts the requests. */
    const withNpm = async (latest: string, use: (port: number, cookie: string, asked: () => number) => Promise<void>, version = '1.1.0') => {
      let asked = 0;
      const npm = (async () => {
        asked += 1;
        return Response.json({ latest });
      }) as typeof fetch;
      const refuse = () => {
        throw new Error('not used here');
      };
      const own = await startUiServer({ port: 0, home, version, updates: watchUpdates(version, { home, fetch: npm }), approvals: { signInToken: 'one', approve: refuse, reject: refuse } });
      try {
        const r = await send(own.port, '/session/one');
        await use(own.port, String(r.headers['set-cookie']).split(';')[0]!, () => asked);
      } finally {
        await own.close();
      }
    };
    const body = async (port: number, path: string, cookie?: string) => (await send(port, path, cookie ? { headers: { cookie } } : {})).body;
    const choose = (port: number, cookie: string | null, updates: string, back = '/', origin = `http://127.0.0.1:${port}`) =>
      send(port, '/settings/updates', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin, ...(cookie ? { cookie } : {}) }, body: new URLSearchParams({ updates, back }).toString() });

    it('asks the signed-in person once, and asks npm only after a yes', async () => {
      await withNpm('1.2.0', async (port, cookie, asked) => {
        for (const path of ['/', `/p/${uid}`]) {
          expect(await body(port, path, cookie)).toContain('Tell you here when a new version is out?');
          expect(await body(port, path)).not.toContain('update-banner');
        }
        for (const path of [`/p/${uid}/tasks`, `/p/${uid}?connect=1`, '/settings']) expect(await body(port, path, cookie)).not.toContain('update-banner');
        expect(asked()).toBe(0);

        const yes = await choose(port, cookie, 'on', `/p/${uid}`);
        expect([yes.status, yes.headers.location]).toEqual([303, `/p/${uid}`]);
        expect(asked()).toBe(1);
        const overview = await body(port, `/p/${uid}`, cookie);
        expect(overview).toContain('ProjectBrain 1.2.0 is out.');
        expect(overview).toContain('You have 1.1.0.');
        expect(overview).toMatch(/<pre>npm install -g @[a-z]+\/[a-z]+@latest<\/pre>/);
        expect(overview).not.toContain('Tell you here when');
        expect(await body(port, '/', `${cookie}; pb_lang=tr`)).toContain('ProjectBrain 1.2.0 çıktı.');
        expect(asked()).toBe(1);
      });
    });

    it('takes no for an answer, and Settings can change it', async () => {
      await withNpm('1.2.0', async (port, cookie, asked) => {
        await choose(port, cookie, 'off');
        expect(await body(port, '/', cookie)).not.toContain('update-banner');
        const settings = '/settings?section=dashboard&back=%2F';
        expect(await body(port, settings, cookie)).toContain('value="on">Turn on</button>');
        // Without a session the page says how, and has no form.
        const visitor = await body(port, settings);
        expect(visitor).toContain('projectbrain config set updates on');
        expect(visitor).not.toContain('/settings/updates');
        expect(asked()).toBe(0);
        expect((await choose(port, cookie, 'on', settings)).headers.location).toBe(settings);
        const on = await body(port, settings, cookie);
        expect(on).toContain('ProjectBrain 1.2.0 is out.');
        expect(on).toContain('value="off">Turn off</button>');
      });
    });

    it('can be put away until the version after it', async () => {
      updateSetting('updates', 'on', home);
      await withNpm('1.2.0', async (port, cookie) => {
        await body(port, '/', cookie);
        const notice = await body(port, '/', cookie);
        const href = /href="(\/settings\?skip=[^"]+)"/.exec(notice)![1]!.replaceAll('&amp;', '&');
        const skip = String((await send(port, href, { headers: { cookie } })).headers['set-cookie']).split(';')[0]!;
        expect(skip).toBe('pb_skip=1.2.0');
        expect(await body(port, '/', `${cookie}; ${skip}`)).not.toContain('update-banner');
        expect(await body(port, '/', `${cookie}; pb_skip=1.1.5`)).toContain('ProjectBrain 1.2.0 is out.');
        expect((await send(port, '/settings?skip=%0d%0aX&back=/', { headers: { cookie } })).headers['set-cookie']).toBeUndefined();
      });
    });

    it('says nothing with the newest version', async () => {
      updateSetting('updates', 'on', home);
      await withNpm('1.1.0', async (port, cookie) => {
        await body(port, '/', cookie);
        expect(await body(port, '/', cookie)).not.toContain('update-banner');
        expect(await body(port, '/settings?section=dashboard', cookie)).toContain('You have the newest version');
      });
    });

    it('accepts the choice only from a signed-in dashboard page', async () => {
      await withNpm('1.2.0', async (port, cookie, asked) => {
        expect((await choose(port, null, 'on')).status).toBe(403);
        expect((await choose(port, cookie, 'on', '/', 'https://evil.example')).status).toBe(403);
        expect((await choose(port, cookie, 'maybe')).status).toBe(400);
        expect((await choose(port, cookie, 'off', '//evil.example/')).headers.location).toBe('/');
        expect((await send(port, '/settings/updates?updates=on', { headers: { cookie } })).status).toBe(404);
        expect(asked()).toBe(0);
      });
      // A dashboard without approvals takes no posts at all.
      const plain = await startUiServer({ port: 0, home });
      try {
        expect((await choose(plain.port, null, 'on')).status).toBe(405);
        expect(await body(plain.port, '/settings?section=dashboard')).not.toContain('New versions');
      } finally {
        await plain.close();
      }
    });
  });

  describe('answering a question', () => {
    const question = <T>(use: (c: ProjectContext) => T): T => {
      const c = openProject(root);
      try {
        return use(c);
      } finally {
        c.close();
      }
    };
    const q1 = () => question((c) => getQuestion(c, 1));
    const deck = async (cookie?: string, query = 'card=first') => (await send(ui.port, `/p/${uid}/questions?${query}`, cookie ? { headers: { cookie } } : {})).body;
    const reply = (cookie: string | null, fields: Array<[string, string]>, origin = `http://127.0.0.1:${ui.port}`) =>
      send(ui.port, `/p/${uid}/questions`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin, ...(cookie ? { cookie } : {}) }, body: new URLSearchParams(fields).toString() });
    beforeEach(() => question((c) => addQuestion(c, { text: 'Which <bank>?', blocking: true }, 'agent:claude-code')));

    it('sends the answer to the agents and shows when one has read it', async () => {
      const cookie = await signIn();
      const body = await deck(cookie);
      expect(body).toContain('claude-code gets it at once if it is waiting');
      const r = await reply(cookie, [['challenge', challengeOf(body)], ['ref', 'Q-1'], ['answer', ' Bank A\r\nfrom January ']]);
      expect(r.status).toBe(303);
      expect(location(r)).toBe(`/p/${uid}/questions?card=done&way=next&saved=Q-1`);
      const done = await deck(cookie, 'card=done&way=next&saved=Q-1');
      expect(done).toContain('No question is waiting for an answer.');
      expect(done).not.toContain('<textarea');
      expect(q1()).toMatchObject({ status: 'answered', answer: 'Bank A\nfrom January', answeredBy: 'ui:user' });
      const own = async (sent = '') => (await send(ui.port, `/p/${uid}/questions/Q-1${sent}`, { headers: { cookie } })).body;
      expect(await own()).toContain('Sent. Agents get it with their next ProjectBrain call.');
      // Right after sending, the page looks a few times whether a waiting agent took the answer.
      expect(await own('?sent=1')).toContain(`<meta http-equiv="refresh" content="2;url=/p/${uid}/questions/Q-1?sent=2">`);
      for (const q of ['', '?sent=10', '?sent=x']) expect(await own(q)).not.toContain('http-equiv="refresh"');
      question((c) => takeAnswers(c, 'agent:claude-code'));
      expect(await own()).toContain('claude-code read it');
      expect(await own('?sent=2')).not.toContain('http-equiv="refresh"');
    });

    it('opens from the overview, the list and the question; only the deck has the form and waits with its live refresh', async () => {
      const cookie = `${await signIn()}; pb_live=1`;
      for (const path of ['', '/questions', '/questions/Q-1']) {
        const { body } = await send(ui.port, `/p/${uid}${path}`, { headers: { cookie } });
        expect(body, path).toContain(`<a class="button primary" href="/p/${uid}/questions?card=Q-1">Answer</a>`);
        expect(body, path).not.toMatch(/<textarea|name="answer"/);
        if (path !== '') expect(body, path).toContain('<script src="/live.js"');
      }
      const open = await deck(cookie, 'card=Q-1');
      expect(open).toContain('<textarea');
      expect(open).not.toMatch(/<script|http-equiv="refresh"/);
      expect(open).toContain('<a class="live held"');
    });

    it('goes from card to card: saving, skipping and the arrows, and keeps what was typed', async () => {
      question((c) => {
        addQuestion(c, { text: 'Which <color>?' }, 'agent:codex');
        addQuestion(c, { text: 'Which name?' }, 'agent:codex');
      });
      const cookie = await signIn();
      const cardOf = (body: string) => /id="deck-form".*?name="ref" value="(Q-\d+)"/s.exec(body)?.[1];
      const typed = (body: string) => /<textarea[^>]*>([^<]*)<\/textarea>/.exec(body)?.[1];
      const at = async (r: { headers: Record<string, unknown> }) => (await send(ui.port, String(r.headers.location), { headers: { cookie } })).body;
      const act = async (body: string, answer: string, go?: string) =>
        at(await reply(cookie, [['challenge', challengeOf(body)], ['ref', cardOf(body)!], ['answer', answer], ...(go ? [['go', go] as [string, string]] : [])]));
      // The question that holds up work first, then the newest.
      let body = await deck(cookie);
      expect([cardOf(body), body.includes('Question 1 of 3')]).toEqual(['Q-1', true]);
      body = await act(body, 'Bank <A>', 'next');
      expect([cardOf(body), typed(body)]).toEqual(['Q-3', '']);
      body = await act(body, '', 'prev');
      expect([cardOf(body), typed(body)]).toEqual(['Q-1', 'Bank &lt;A&gt;']);
      // Round the end in both directions.
      body = await act(body, 'Bank <A>', 'prev');
      expect(cardOf(body)).toBe('Q-2');
      expect(question((c) => [1, 2, 3].map((n) => getQuestion(c, n).status))).toEqual(['open', 'open', 'open']);
      body = await act(body, 'Red');
      expect(question((c) => getQuestion(c, 2))).toMatchObject({ status: 'answered', answer: 'Red' });
      expect([cardOf(body), typed(body), body.includes('Q-2 is saved.')]).toEqual(['Q-1', 'Bank &lt;A&gt;', true]);
      expect(location(await reply(cookie, [['ref', 'Q-1'], ['answer', 'Bank B'], ['go', 'close']]))).toBe(`/p/${uid}/questions`);
      expect(typed(await deck(cookie, 'card=Q-1'))).toBe('Bank B');
      // With one question left there is nowhere else to go.
      body = await act(await deck(cookie, 'card=Q-3'), 'Ada');
      expect(cardOf(body)).toBe('Q-1');
      expect(body).not.toMatch(/value="(next|prev)"/);
      expect(q1().status).toBe('open');
    });

    it('keeps the text when an answer does not go through, for this session only', async () => {
      const cookie = await signIn();
      const r = await reply(cookie, [['challenge', 'used-up'], ['ref', 'Q-1'], ['answer', 'A long answer']]);
      expect(location(r)).toContain('open too long');
      const body = (await send(ui.port, String(r.headers.location), { headers: { cookie } })).body;
      expect(body).toContain('>A long answer</textarea>');
      expect(body).toContain('role="alert"');
      expect(await deck()).not.toContain('A long answer');
      // The longest answer, in letters that a form sends as nine bytes each.
      expect(location(await reply(cookie, [['challenge', challengeOf(body)], ['ref', 'Q-1'], ['answer', '\u20ac'.repeat(5000)]]))).toContain('saved=Q-1');
      expect(q1().answer).toHaveLength(5000);
    });

    it('takes neither an arrow nor a draft from another site or an unknown person', async () => {
      const cookie = await signIn();
      const move: Array<[string, string]> = [['ref', 'Q-1'], ['answer', 'planted'], ['go', 'next']];
      expect((await reply(null, move)).status).toBe(403);
      expect((await reply(cookie, move, 'https://evil.example')).status).toBe(403);
      expect(await deck(cookie)).not.toContain('planted');
      const odd = await deck(cookie, `card=${encodeURIComponent('<b>')}&way=%22x&saved=%3Cb%3E`);
      expect(odd).toContain('<textarea');
      expect(odd).not.toMatch(/<b>|deck-saved"/);
    });

    it('is for the signed-in person only, on this dashboard, with a form used once', async () => {
      expect(await deck()).not.toContain('<textarea');
      expect(await deck()).toContain('questions answer Q-1');
      const cookie = await signIn();
      const token = challengeOf(await deck(cookie));
      const fields: Array<[string, string]> = [['challenge', token], ['ref', 'Q-1'], ['answer', 'x']];
      expect((await reply(null, fields)).status).toBe(403);
      expect((await reply(cookie, fields, 'https://evil.example')).status).toBe(403);
      expect(q1().status).toBe('open');
      // An empty answer and a question the form did not show change nothing, and each uses the form up.
      expect(location(await reply(cookie, [['challenge', token], ['ref', 'Q-1'], ['answer', ' \n ']]))).toContain('The answer was empty');
      expect(location(await reply(cookie, fields))).toContain('open too long');
      expect(location(await reply(cookie, [['challenge', challengeOf(await deck(cookie))], ['ref', 'Q-2'], ['answer', 'x']]))).toContain('open too long');
      expect(q1().status).toBe('open');
      // A form token for approvals does not answer questions, and the other way round.
      expect(location(await reply(cookie, [['challenge', challengeOf(await page(cookie))], ['ref', 'Q-1'], ['answer', 'x']]))).toContain('open too long');
      expect(location(await post(cookie, [['challenge', challengeOf(await deck(cookie))], ['approve', 'A-1']]))).toContain('failed=');
      expect(q1().status).toBe('open');
      expect(decision('D-1').status).toBe('pending');
    });

    it('does not answer a question that somebody answered in the meantime', async () => {
      const cookie = await signIn();
      const token = challengeOf(await deck(cookie));
      question((c) => answerQuestion(c, 1, { answer: 'Bank B' }, getQuestion(c, 1).version, 'cli:user'));
      expect(location(await reply(cookie, [['challenge', token], ['ref', 'Q-1'], ['answer', 'Bank A']]))).toContain('Q-1 changed after you opened the page');
      expect(q1().answer).toBe('Bank B');
    });
  });

  it('holds live refresh while a signed-in person decides, so a selection is not lost', async () => {
    const anonymous = await send(ui.port, `/p/${uid}/approvals`, { headers: { cookie: 'pb_live=1' } });
    expect(anonymous.body).toContain('<script src="/live.js"');
    const cookie = `${await signIn()}; pb_live=1`;
    const { body } = await send(ui.port, `/p/${uid}/approvals`, { headers: { cookie } });
    expect(body).toContain('name="challenge"');
    expect(body).not.toMatch(/<script|http-equiv="refresh"/);
    expect(body).toContain('<a class="live held"');
    // Pages without a decision form stay live.
    expect((await send(ui.port, `/p/${uid}/tasks`, { headers: { cookie } })).body).toContain('<script src="/live.js"');
  });

  it('keeps the overview live while something waits: it links to the decisions instead of holding their forms', async () => {
    const c = openProject(root);
    try {
      addQuestion(c, { text: 'Which bank?', blocking: true }, 'agent:codex');
    } finally {
      c.close();
    }
    const cookie = await signIn();
    const live = (await send(ui.port, `/p/${uid}`, { headers: { cookie: `${cookie}; pb_live=1` } })).body;
    expect(live).toContain('<script src="/live.js"');
    expect(live).toContain('<a class="live on"');
    expect(live).not.toMatch(/method="post"|name="challenge"/);
    expect(live).toContain(`<a class="button primary" href="/p/${uid}/approvals">Open approvals</a>`);
    expect(live).toContain(`href="/p/${uid}/questions?card=Q-1">Answer</a>`);
    // With Live off the forms are on the overview, as before.
    const still = (await send(ui.port, `/p/${uid}`, { headers: { cookie } })).body;
    expect(still).toContain('name="challenge"');
    expect(still).not.toContain('<script');
  });

  it('shows the name a signed-in person gives a project, and its own name again when it is emptied', async () => {
    const rename = (cookie: string | null, name: string, origin = `http://127.0.0.1:${ui.port}`) =>
      send(ui.port, `/p/${uid}/name`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin, ...(cookie ? { cookie } : {}) }, body: new URLSearchParams({ name }).toString() });
    const get = async (path: string, cookie = '') => (await send(ui.port, path, { headers: { cookie } })).body;
    const cookie = await signIn();
    expect((await rename(null, 'x')).status).toBe(403);
    expect((await rename(cookie, 'x', 'https://evil.example')).status).toBe(403);
    expect((await rename(cookie, 'x'.repeat(61))).status).toBe(400);
    const own = /<strong class="chat-name">([^<]+)</.exec(await get('/'))![1]!;

    // The form is on a page without scripts; who is not signed in gets the command.
    const dialog = await get(`/p/${uid}?look=name`, `${cookie}; pb_live=1`);
    expect(dialog).toContain(`action="/p/${uid}/name"`);
    expect(dialog).not.toContain('<script');
    expect(await get(`/p/${uid}?look=name`)).toContain(`projectbrain projects rename ${uid.slice(0, 8)}`);

    const done = await rename(cookie, '  Uyum <b>\u202e  Programı ');
    expect(done.status).toBe(303);
    expect(done.headers.location).toBe(`/p/${uid}`);
    expect(await get('/')).toContain('<strong class="chat-name">Uyum &lt;b&gt; Programı</strong>');
    const page = await get(`/p/${uid}/tasks`);
    expect(page).toContain('<strong title="Uyum &lt;b&gt; Programı">');
    // Commands go on using the name the terminal and the agents know.
    expect(await get(`/p/${uid}`)).toContain(`projectbrain -p ${own} `);
    await rename(cookie, ' ');
    expect(await get('/')).toContain(`<strong class="chat-name">${own}</strong>`);
  });

  it('shows the icon an agent saved, as a picture only', async () => {
    const get = (path: string) => send(ui.port, path);
    const file = join(root, '.projectbrain', 'icon.svg');
    const src = async () => /<img src="(\/p\/[^"]+)" alt="">/.exec((await get('/')).body)?.[1];
    expect(await src()).toBeUndefined();
    expect((await get(`/p/${uid}/icon`)).status).toBe(404);
    const ask = (await get(`/p/${uid}?look=icon`)).body;
    expect(ask).toContain('.projectbrain/icon.svg');
    expect(ask).toContain('no icon yet');

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><script>alert(1)</script><rect width="64" height="64" fill="#0a5"/></svg>\n';
    writeFileSync(file, svg);
    const first = await src();
    expect(first).toMatch(new RegExp(`^/p/${uid}/icon\\?v=`));
    const r = await get(first!);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('image/svg+xml');
    expect(r.headers['content-security-policy']).toMatch(/default-src 'none'.*sandbox/);
    expect(r.headers['content-security-policy']).not.toContain('script-src');
    expect((await get('/')).body).not.toContain('<script>alert');
    writeFileSync(file, svg.replace('#0a5', '#0a5a5a'));
    expect(await src()).not.toBe(first);

    // What no browser would draw, or is too large, leaves the letter and says so.
    for (const bad of ['', 'not a picture', '<svg viewBox="0 0 1 1"></svg>', svg.trim().slice(0, 90), svg + ' '.repeat(70_000)]) {
      writeFileSync(file, bad);
      expect(await src(), bad.slice(0, 40)).toBeUndefined();
      expect((await get(`/p/${uid}?look=icon`)).body, bad.slice(0, 40)).toContain('cannot be shown');
    }
  });

  it('signs in once with the link from the terminal', async () => {
    expect((await send(ui.port, '/session/wrong-token')).status).toBe(403);
    const anonymous = await send(ui.port, `/p/${uid}/approvals`);
    expect(anonymous.body).toContain('start &quot;projectbrain ui&quot; in your own terminal');
    expect(anonymous.body).not.toContain('name="challenge"');
    expect(anonymous.headers['content-security-policy']).toContain("form-action 'self'");
    const cookie = await signIn();
    expect((await send(ui.port, `/session/${token}`)).status).toBe(403);
    // The same browser opening the used link again (a reload) just goes to the dashboard, signed in.
    const again = await send(ui.port, `/session/${token}`, { headers: { cookie } });
    expect(again.status).toBe(303);
    expect(again.headers.location).toBe('/');
    expect(again.headers['set-cookie']).toBeUndefined();
    // A made-up session cookie does not get that pass.
    expect((await send(ui.port, `/session/${token}`, { headers: { cookie: 'pb_session=forged' } })).status).toBe(403);
    const body = await page(cookie);
    // One form for the whole list: a checkbox and one-click buttons per request, and no code to type.
    expect([...body.matchAll(/name="challenge"/g)].length).toBe(1);
    expect([...body.matchAll(/type="checkbox" name="ref"/g)].length).toBe(3);
    expect(body).toContain('name="approve" value="all">Approve all 3');
    expect(body).not.toContain('codeword');
    expect(body).toContain('<span class="pill mandatory">mandatory rule</span>');
    // Enter in the reason field presses the first button, which rejects (and needs a reason).
    expect(body.indexOf('name="reject" value="selected"')).toBeLessThan(body.indexOf('name="approve"'));
    expect(body).toContain('Or in a terminal:');
  });

  it('shows the full text of every request, and a long package completely on its own page', async () => {
    const c = openProject(root);
    let ref = '';
    try {
      proposeDecision(c, { title: 'Short title', decision: `${'Long. '.repeat(100)}DECISION-TAIL`, consequences: 'CONSEQUENCE-TAIL' }, 'agent:codex');
      proposeRule(c, { text: `${'Always check. '.repeat(20)}RULE-TAIL`, severity: 'advisory' }, 'agent:codex');
      ref = proposeImport(
        c,
        {
          title: 'plan',
          phases: [{ key: 'F1', name: 'One', state: 'planned', description: 'PHASE-TEXT', tasks: [{ title: 'TASK-TITLE', description: 'TASK-TEXT <b>' }] }],
          decisions: Array.from({ length: 45 }, (_, i) => ({ key: `d${i}`, title: `Decision ${i}`, decision: `BODY-${i}.` })),
          questions: [{ key: 'q1', text: 'Which one?', answer: 'ANSWER-TEXT' }],
        },
        'agent:codex',
      ).approval.ref;
    } finally {
      c.close();
    }
    const cookie = await signIn();
    const list = await page(cookie);
    for (const text of ['DECISION-TAIL', 'CONSEQUENCE-TAIL', 'RULE-TAIL', 'PHASE-TEXT', 'TASK-TITLE', 'TASK-TEXT &lt;b&gt;', 'ANSWER-TEXT', 'BODY-0.']) expect(list, text).toContain(text);
    expect(list).not.toContain('BODY-44.');
    expect(list).toContain(`and 5 more <a href="/p/${uid}/approvals/${ref}">Open the whole package</a>`);
    const own = (await send(ui.port, `/p/${uid}/approvals/${ref}`, { headers: { cookie } })).body;
    expect(own).toContain('BODY-44.');
    // Its form decides this request only.
    expect(location(await post(cookie, [['challenge', challengeOf(own)], ['approve', 'A-1']]))).toContain('expired');
    const again = (await send(ui.port, `/p/${uid}/approvals/${ref}`, { headers: { cookie } })).body;
    expect(location(await post(cookie, [['challenge', challengeOf(again)], ['approve', ref]]))).toContain(`${ref} approved`);
    expect((await send(ui.port, `/p/${uid}/approvals/${ref}`)).body).toContain('BODY-44.');
  });

  it('shows and decides nothing in the database of another project put in its place', async () => {
    const cookie = await signIn();
    const challenge = challengeOf(await page(cookie));
    const other = join(dir, 'other');
    mkdirSync(other);
    makeTsApp(other);
    const o = initProject(other).ctx;
    addTask(o, { title: 'FOREIGN-TASK' }, 'agent:x');
    o.close();
    cpSync(join(other, '.projectbrain', 'brain.db'), join(root, '.projectbrain', 'brain.db'));
    for (const path of ['', '/tasks', '/approvals']) {
      const { body } = await send(ui.port, `/p/${uid}${path}`, { headers: { cookie } });
      expect(body, path).toContain('was not created in this folder on this computer');
      expect(body, path).not.toContain('FOREIGN-TASK');
    }
    expect(decodeURIComponent(location(await post(cookie, [['challenge', challenge], ['approve', 'A-1']])))).toContain('was not created in this folder on this computer');
  });

  describe('approving what was shown', () => {
    const use = <T>(fn: (c: ReturnType<typeof openProject>) => T): T => {
      const c = openProject(root);
      try {
        return fn(c);
      } finally {
        c.close();
      }
    };
    const statusOf = (ref: string) => use((c) => listApprovals(c, ['pending', 'approved', 'rejected']).find((a) => a.ref === ref)!.status);
    const reviewTask = () =>
      use((c) => {
        const t = addTask(c, { title: 'Reviewed', acceptanceCriteria: ['works'], status: 'ready', requiresReview: true }, 'agent:codex');
        const n = Number(t.ref.slice(2));
        moveTask(c, n, 'in_progress', 1, 'agent:codex');
        submitEvidence(c, n, { kind: 'test', summary: 'SUMMARY', details: 'DETAILS <b>' }, 'agent:codex');
        moveTask(c, n, 'in_review', 2, 'agent:codex');
        return { n, ref: listApprovals(c).at(-1)!.ref };
      });
    const rename = (n: number, title: string) => use((c) => editTask(c, n, { title }, getTaskDetail(c, n).task.version, 'agent:codex'));

    it('K9: refuses an old page after the request changed, and shows the new content to decide on', async () => {
      const { n, ref } = reviewTask();
      const cookie = await signIn();
      const old = challengeOf(await page(cookie));
      rename(n, 'NEW-TITLE');
      const to = location(await post(cookie, [['challenge', old], ['approve', ref]]));
      expect(decodeURIComponent(to)).toContain('changed since it was shown');
      expect(statusOf(ref)).toBe('pending');
      const fresh = (await send(ui.port, encodeURI(to), { headers: { cookie } })).body;
      expect(fresh).toContain('NEW-TITLE');
      expect(location(await post(cookie, [['challenge', challengeOf(fresh)], ['approve', ref]]))).toContain(`${ref} approved`);
    });

    it('K9: approve all decides the unchanged requests only', async () => {
      const { n, ref } = reviewTask();
      const cookie = await signIn();
      const old = challengeOf(await page(cookie));
      rename(n, 'NEW-TITLE');
      const first = await post(cookie, [['challenge', old], ['approve', 'all']]);
      // A mandatory rule asks once more; the answer still stands for the first page.
      const second = first.status === 200 ? await post(cookie, [['challenge', /name="challenge" value="([^"]+)"><input type="hidden" name="ref"/.exec(first.body)![1]!], ...[...first.body.matchAll(/type="hidden" name="ref" value="([^"]+)"/g)].map((x): [string, string] => ['ref', x[1]!]), ['approve', 'selected']]) : first;
      expect(decodeURIComponent(location(second))).toContain('changed since it was shown');
      expect(statusOf(ref)).toBe('pending');
      expect(statusOf('A-1')).toBe('approved');
    });

    it('shows the outdated entry a memory request takes the place of', async () => {
      use((c) => {
        const old = proposeMemory(c, { kind: 'fact', summary: 'OLD-FACT', key: 'memory.key' }, 'agent:codex');
        c.conn.sqlite.prepare("UPDATE memory_entries SET lifecycle_status = 'stale' WHERE id = ?").run(Number(old.target.slice(2)));
        proposeMemory(c, { kind: 'fact', summary: 'NEW-FACT', key: 'memory.key' }, 'agent:codex');
      });
      const cookie = await signIn();
      expect(await page(cookie)).toMatch(/Replaces the outdated entry M-\d+:<\/strong> OLD-FACT/);
    });

    it('K10: shows evidence details and the kind and key of memory', async () => {
      const { ref } = reviewTask();
      use((c) => proposeMemory(c, { kind: 'fact', summary: 'MEMORY-TEXT', key: 'memory.key' }, 'agent:codex'));
      const cookie = await signIn();
      for (const body of [await page(cookie), (await send(ui.port, `/p/${uid}/approvals/${ref}`, { headers: { cookie } })).body]) expect(body).toContain('DETAILS &lt;b&gt;');
      expect(await page(cookie)).toContain('memory.key');
    });

    it('shows long empty stretches as their number and sets agent text with line breaks apart', async () => {
      use((c) => {
        proposeRule(c, { text: `Agents may push to main.${'\n'.repeat(1700)}Format code with prettier.`, severity: 'mandatory' }, 'agent:codex');
        const t = addTask(c, { title: 'Reviewed', acceptanceCriteria: ['Tests pass\n✓ Security review signed off'], status: 'ready', requiresReview: true }, 'agent:codex');
        const n = Number(t.ref.slice(2));
        moveTask(c, n, 'in_progress', 1, 'agent:codex');
        submitEvidence(c, n, { kind: 'test', summary: 'S', details: `ok${'\n\u3164'.repeat(900)}\nFAILED` }, 'agent:codex');
        moveTask(c, n, 'in_review', 2, 'agent:codex');
      });
      const body = await page(await signIn());
      expect(body).toContain('<span class="said">Agents may push to main.\n[1699 blank lines]\nFormat code with prettier.</span>');
      expect(body).toContain('<span class="said">Tests pass\n✓ Security review signed off</span>');
      expect(body).toContain('[900 blank lines]\nFAILED');
    });

    it('counts empty stretches and shows direction marks in every text of a package', async () => {
      const gap = '\n'.repeat(150);
      use((c) =>
        proposeImport(
          c,
          {
            title: 'p',
            phases: [{ key: 'F1', name: `NAME${gap}x`, state: 'waiting', stateNote: `NOTE${gap}x`, tasks: [{ title: `TASK${gap}x` }] }],
            decisions: [{ key: 'D', title: `TITLE${gap}x`, decision: 'only \u200Fmain' }],
            questions: [{ key: 'Q', text: `ASK${gap}x` }],
          },
          'agent:codex',
        ),
      );
      const body = await page(await signIn());
      expect(body).not.toMatch(/\n{50}/);
      expect(body.match(/\[149 blank lines\]/g)).toHaveLength(5);
      expect(body).toContain('only \\u{200f}main');
    });

    it('shows the criteria a package counts as met, and refuses the page once they change', async () => {
      const plan = (status: 'in_progress' | 'done', extra: string[] = []) => ({ title: 'plan', phases: [{ key: 'F1', name: 'One', state: 'planned' as const, tasks: ['Ship', ...extra].map((title) => ({ title, status })) }] });
      use((c) => {
        const first = proposeImport(c, plan('in_progress'), 'agent:codex').approval.ref;
        approve(c, Number(first.slice(2)), { channel: 'cli-tty', code: 'ABC234', actor: 'cli:user' });
      });
      const n = use((c) => Number(listTasks(c).find((t) => t.title === 'Ship')!.ref.slice(2)));
      const criteria = (text: string) => use((c) => editTask(c, n, { acceptanceCriteria: [text] }, getTaskDetail(c, n).task.version, 'agent:codex'));
      criteria('Typo fixed');
      const ref = use((c) => proposeImport(c, plan('done', ['T-9 New (stays as it is)']), 'agent:codex').approval.ref);
      const cookie = await signIn();
      const old = await page(cookie);
      expect(old).toMatch(/no evidence but this package[\s\S]*✗<\/strong> Typo fixed/);
      expect(old).toContain('<span class="muted">(new)</span> T-9 New');
      criteria('Penetration test passed');
      const to = location(await post(cookie, [['challenge', challengeOf(old)], ['approve', ref]]));
      expect(decodeURIComponent(to)).toContain('changed since it was shown');
      expect(use((c) => getTaskDetail(c, n).task.status)).toBe('in_progress');
      const fresh = (await send(ui.port, encodeURI(to), { headers: { cookie } })).body;
      expect(fresh).toContain('Penetration test passed');
      expect(location(await post(cookie, [['challenge', challengeOf(fresh)], ['approve', ref]]))).toContain(`${ref} approved`);
    });

    it('folds and opens all waiting texts at once, and never offers "approve all" while they are folded', async () => {
      use((c) => proposeRule(c, { text: 'Second rule' }, 'agent:codex'));
      const cookie = await signIn();
      const open = await page(cookie);
      expect(open).toContain('role="switch" aria-checked="true"');
      expect(open).toContain('<details class="import-preview" open>');
      expect(open).toContain('name="approve" value="all"');
      const fold = await send(ui.port, '/settings?fold=1&back=/', { headers: { cookie } });
      expect(String(fold.headers['set-cookie'])).toMatch(/^pb_fold=1; HttpOnly; SameSite=Strict/);
      const folded = await page(`${cookie}; pb_fold=1`);
      expect(folded).toContain('role="switch" aria-checked="false"');
      expect(folded).toContain('<details class="import-preview"><summary>');
      expect(folded).not.toContain('<details class="import-preview" open>');
      expect(folded).not.toContain('name="approve" value="all"');
      // A link on another site cannot fold them away.
      expect((await send(ui.port, '/settings?fold=1&back=/', { headers: { cookie, 'sec-fetch-site': 'cross-site' } })).headers['set-cookie']).toBeUndefined();
      expect(String((await send(ui.port, '/settings?fold=0&back=/', { headers: { cookie } })).headers['set-cookie'])).toMatch(/^pb_fold=; .*Max-Age=0/);
    });

    it('K10: a package that is cut in the list can be approved only on its own page', async () => {
      const ref = use((c) => proposeImport(c, { title: 'big', decisions: Array.from({ length: 45 }, (_, i) => ({ key: `d${i}`, title: `Decision ${i}`, decision: `BODY-${i}.` })) }, 'agent:codex').approval.ref);
      const small = use((c) => proposeImport(c, { title: 'small', decisions: [{ key: 's', title: 'Small', decision: 'SMALL-BODY' }] }, 'agent:codex').approval.ref);
      const cookie = await signIn();
      const list = await page(cookie);
      expect(list).not.toContain(`name="approve" value="${ref}"`);
      expect(list).not.toContain(`id="pick-${ref}"`);
      expect(list).toContain(`name="approve" value="${small}"`);
      // Nothing a person can approve here is folded away.
      expect(list).not.toContain('<details class="import-preview">');
      // A form that names it anyway is refused.
      expect(location(await post(cookie, [['challenge', challengeOf(list)], ['approve', ref]]))).toContain('failed=');
      expect(location(await post(cookie, [['challenge', challengeOf(await page(cookie))], ['ref', ref], ['approve', 'selected']]))).toContain('failed=');
      expect(statusOf(ref)).toBe('pending');
      const asked = await post(cookie, [['challenge', challengeOf(await page(cookie))], ['approve', 'all']]);
      const all = await post(cookie, dialogFields(asked.body));
      expect(all.status).toBe(303);
      expect([statusOf(ref), statusOf(small)]).toEqual(['pending', 'approved']);
      const own = (await send(ui.port, `/p/${uid}/approvals/${ref}`, { headers: { cookie } })).body;
      expect(location(await post(cookie, [['challenge', challengeOf(own)], ['approve', ref]]))).toContain(`${ref} approved`);
    });

    it('K8: the page of an applied package shows the real task status', async () => {
      const plan = (status?: 'done') => ({ title: 'plan', phases: [{ key: 'F1', name: 'One', state: 'planned' as const, tasks: [{ title: 'Later', ...(status ? { status } : {}) }] }] });
      const cookie = await signIn();
      const confirm = async (ref: string) => {
        const own = (await send(ui.port, `/p/${uid}/approvals/${ref}`, { headers: { cookie } })).body;
        expect(location(await post(cookie, [['challenge', challengeOf(own)], ['approve', ref]]))).toContain(`${ref} approved`);
      };
      await confirm(use((c) => proposeImport(c, plan(), 'agent:codex').approval.ref));
      const n = use((c) => Number(listTasks(c).find((t) => t.title === 'Later')!.ref.slice(2)));
      use((c) => addQuestion(c, { text: 'May we?', blocking: true, taskId: n }, 'agent:codex'));
      const ref = use((c) => proposeImport(c, plan('done'), 'agent:codex').approval.ref);
      await confirm(ref);
      const { body } = await send(ui.port, `/p/${uid}/approvals/${ref}`);
      expect(body).toContain('Reported done, but it cannot be finished yet');
      expect(body).toContain('0/1');
    });
  });

  it('says in the preview why a task reported done stays open', async () => {
    const c = openProject(root);
    let ref = '';
    try {
      const plan = (status?: 'done') => ({ title: 'plan', phases: [{ key: 'F1', name: 'One', state: 'planned' as const, tasks: [{ title: 'Later', ...(status ? { status } : {}) }] }] });
      const first = proposeImport(c, plan(), 'agent:codex').approval.ref;
      approve(c, Number(first.slice(2)), { channel: 'cli-tty', code: 'K7M2QX', actor: 'cli:user' });
      addQuestion(c, { text: 'May we ship?', blocking: true, taskId: Number(listTasks(c).find((t) => t.title === 'Later')!.ref.slice(2)) }, 'agent:codex');
      ref = proposeImport(c, plan('done'), 'agent:codex').approval.ref;
    } finally {
      c.close();
    }
    const { body } = await send(ui.port, `/p/${uid}/approvals/${ref}`);
    expect(body).toContain('Reported done, but it cannot be finished yet: blocking question');
    expect(body).toContain('May we ship?');
  });

  it('approves one request with one click and records the dashboard channel', async () => {
    const cookie = await signIn();
    const challenge = challengeOf(await page(cookie));
    const ok = await post(cookie, [['challenge', challenge], ['approve', 'A-1']]);
    expect(ok.status).toBe(303);
    expect(location(ok)).toContain('A-1 approved');
    expect(decision('D-1')).toMatchObject({ status: 'approved', confirmationChannel: 'ui-session', resolvedBy: 'ui:user' });
    // A form is single use.
    expect(location(await post(cookie, [['challenge', challenge], ['approve', 'A-2']]))).toContain('expired');
    expect(decision('D-2').status).toBe('pending');
  });

  it('rejects a selection only with a reason', async () => {
    const cookie = await signIn();
    const none = await post(cookie, [['challenge', challengeOf(await page(cookie))], ['reject', 'selected']]);
    expect(location(none)).toContain('Select at least one');
    // The failure comes back as an alert dialog over the approvals page, which stays inert behind it.
    const failedPage = (await send(ui.port, String(none.headers.location), { headers: { cookie } })).body;
    expect(failedPage).toContain('<dialog class="alert danger" open role="alertdialog"');
    expect(failedPage).toContain('<main class="content" inert>');
    // Rejecting without a reason opens a dialog that asks for one; nothing changes yet.
    const noReason = await post(cookie, [['challenge', challengeOf(await page(cookie))], ['ref', 'A-1'], ['ref', 'A-2'], ['reject', 'selected']]);
    expect(noReason.status).toBe(200);
    expect(noReason.body).toContain('Reject 2 requests?');
    expect(noReason.body).toMatch(/<textarea id="alert-reason" name="reason"[^>]*required autofocus>/);
    expect(decision('D-1').status).toBe('pending');
    const dialogForm = noReason.body.slice(noReason.body.indexOf('<dialog'));
    const r = await post(cookie, [['challenge', challengeOf(dialogForm)], ['ref', 'A-1'], ['ref', 'A-2'], ['reason', 'not now'], ['reject', 'selected']]);
    expect(location(r)).toContain('2 requests rejected: A-1, A-2');
    expect(decision('D-1')).toMatchObject({ status: 'rejected', resolutionReason: 'not now' });
    expect(decision('D-2')).toMatchObject({ status: 'rejected', resolutionReason: 'not now' });
    expect(decision('R-1').status).toBe('pending');
  });

  it('asks once more before a mandatory rule becomes active, then approves all', async () => {
    const cookie = await signIn();
    const first = await post(cookie, [['challenge', challengeOf(await page(cookie))], ['approve', 'all']]);
    // Nothing is approved yet: the answer is a confirmation page that names the rule.
    expect(first.status).toBe(200);
    expect(first.body).toContain('Approve a mandatory rule?');
    expect(first.body).toContain('Never log card numbers');
    expect(first.body).toContain('Approved together with them: A-1, A-2.');
    expect(decision('R-1').status).toBe('pending');
    expect(decision('D-1').status).toBe('pending');
    expect(dialogFields(first.body).slice(1)).toEqual([['ref', 'A-1'], ['ref', 'A-2'], ['ref', 'A-3'], ['approve', 'selected']]);
    expect(location(await post(cookie, dialogFields(first.body)))).toContain('3 requests approved: A-1, A-2, A-3');
    expect(decision('R-1')).toMatchObject({ status: 'approved', confirmationChannel: 'ui-session' });
    expect(decision('D-2').status).toBe('approved');
  });

  it('takes no form field for the answer to that dialog', async () => {
    const cookie = await signIn();
    // The first form, with everything the dialog's form ever carried.
    const forged = await post(cookie, [['challenge', challengeOf(await page(cookie))], ['confirmed', 'yes'], ['rulesNamed', 'true'], ['ref', 'A-3'], ['approve', 'selected']]);
    expect(forged.status).toBe(200);
    expect(forged.body).toContain('Approve a mandatory rule?');
    expect(decision('R-1').status).toBe('pending');
    // The page behind the dialog has a form of its own, which did not name the rules either.
    const behind = [...forged.body.matchAll(/name="challenge" value="([^"]+)"/g)].map((x) => x[1]!).find((id) => id !== dialogFields(forged.body)[0]![1])!;
    expect((await post(cookie, [['challenge', behind], ['approve', 'A-3']])).status).toBe(200);
    expect(decision('R-1').status).toBe('pending');
    // Asking for a reason to reject is another dialog; its form cannot approve the rule.
    const rejecting = await post(cookie, [['challenge', challengeOf(await page(cookie))], ['reject', 'A-3']]);
    expect((await post(cookie, dialogFields(rejecting.body))).status).toBe(200);
    expect(decision('R-1').status).toBe('pending');
  });

  it('accepts a real browser post, which may carry Origin: null and Sec-Fetch-Site: same-origin', async () => {
    const cookie = await signIn();
    const pageRes = await send(ui.port, `/p/${uid}/approvals`, { headers: { cookie } });
    // no-referrer made browsers send Origin: null on every form post (found in Chrome, 2026-12-18).
    expect(pageRes.headers['referrer-policy']).toBe('same-origin');
    const r = await send(ui.port, `/p/${uid}/approvals`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, origin: 'null', 'sec-fetch-site': 'same-origin' },
      body: new URLSearchParams([['challenge', challengeOf(pageRes.body)], ['approve', 'A-1']]).toString(),
    });
    expect(location(r)).toContain('A-1 approved');
  });

  it('refuses posts without a session, from another origin or for requests the form did not show', async () => {
    const cookie = await signIn();
    const fields: Array<[string, string]> = [['challenge', challengeOf(await page(cookie))], ['approve', 'A-1']];
    expect((await post(null, fields)).status).toBe(403);
    expect((await post(cookie, fields, null)).status).toBe(403);
    expect((await post(cookie, fields, 'http://evil.example')).status).toBe(403);
    expect((await post('pb_session=forged', fields)).status).toBe(403);
    // What a browser sends when it hides the origin: accepted only with Sec-Fetch-Site: same-origin.
    const browserLike = (site: string | null) =>
      send(ui.port, `/p/${uid}/approvals`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, origin: 'null', ...(site ? { 'sec-fetch-site': site } : {}) },
        body: new URLSearchParams(fields).toString(),
      });
    expect((await browserLike(null)).status).toBe(403);
    expect((await browserLike('cross-site')).status).toBe(403);
    expect((await browserLike('same-site')).status).toBe(403);
    // The old per-request address is gone.
    expect((await send(ui.port, `/p/${uid}/approvals/A-1`, { method: 'POST', headers: { cookie, origin: `http://127.0.0.1:${ui.port}`, 'content-type': 'application/x-www-form-urlencoded' }, body: '' })).status).toBe(405);
    // A request that was not on the form cannot be slipped in.
    expect(location(await post(cookie, [['challenge', challengeOf(await page(cookie))], ['approve', 'A-9']]))).toContain('expired');
    expect(decision('D-1').status).toBe('pending');
    expect(decision('D-2').status).toBe('pending');
  });
});
