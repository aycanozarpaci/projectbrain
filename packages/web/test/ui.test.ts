import { request } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addHandoff, addQuestion, addTask, getContext, moveTask, hookCommand, proposeImport, initProject, listApprovals, listEvents, openProject, proposeDecision, proposeRule, recordBriefDelivery, recordContextDelivery, recordSession, registerProject, setRecordLanguage, tokenSavings, updateSetting } from '@projectbrain/core';
import { approve, reject } from '@projectbrain/core/trusted';
import { makeTsApp, removeDir, tempDir, writeFiles } from '../../core/test/helpers.js';
import { safeBack, startUiServer } from '../src/server.js';
import { CATALOGS } from '../src/i18n.js';
import { ago, overviewPage, when } from '../src/pages.js';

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
    expect(body).toContain(`proposed decision <a class="ref-link" href="/p/${uid}/decisions">D-1</a>`);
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
    expect(task).toMatch(/<a href="\/p\/[0-9a-f]+\/tasks" class="current" aria-current="page">/);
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
    expect(list).toMatch(/<h2>.*Open phases.*<\/h2><ul class="phase-list card flush"><li><a class="phase-row in_progress" href="\/p\/[0-9a-f]+\/phases\/P-2">/s);
    expect(list).toContain('<span class="phase-note">decision of a team mate</span>');
    expect(list).toContain('Done (1)');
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
    expect(overview).toMatch(/<h2><svg class="i"[^>]*>.*?<\/svg><span>Agents<\/span><\/h2>/);
    expect(overview).toMatch(/<strong>codex<\/strong><span class="seen">last ProjectBrain call (just now|\d+ minutes? ago)<\/span>/);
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
    const waiting = overview.slice(overview.indexOf('Waiting for you</span></h2>'), overview.indexOf('Next work</span></h2>'));
    expect([...waiting.matchAll(/<li>/g)].length).toBe(5); // 4 approvals + 1 blocking question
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
    const wiz = await startUiServer({ port: 0, home, claudeConfig, cliBin: '/opt/pb/bin.js' });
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
      expect(dialog(await at('connect=2&sel=1&claude=1'))).toContain('nothing to install');
      writeFiles(root, { '.claude/settings.local.json': JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: hookCommand('/opt/pb/bin.js') }] }] } }) });
      expect(dialog(await at('connect=2&sel=1&claude=1&hook=1'))).toContain('<li class="ok">');

      // Step 3: Claude Code's own file says which spelling of the path loads the server.
      b = dialog(await at('connect=3&sel=1&claude=1'));
      expect(b).toContain(`Sessions opened as &quot;${spelled}&quot; load ProjectBrain.`);
      if (caseInsensitive) {
        expect(b).toContain(`Sessions opened as &quot;${other}&quot; get no ProjectBrain tools yet.`);
        expect(b).toContain(`claude mcp add --transport stdio --scope local projectbrain -- node &quot;/opt/pb/bin.js&quot; mcp --root &quot;${other}&quot;`);
      } else {
        expect(b).not.toContain('get no ProjectBrain tools yet.');
      }
      expect(b).not.toContain(`--root &quot;${spelled}&quot;`);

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
      expect(on.body).toContain('<meta http-equiv="refresh" content="10">');
      expect(on.body).toMatch(/<a class="live on" href="\/settings\?live=0&amp;back=/);
      expect(on.body).not.toMatch(/<script|\son\w+=/i);
      expect(on.headers['content-security-policy']).toBe(off.headers['content-security-policy']);
    }
    // A one-time message is not repeated by the toggle.
    expect((await get(ui.port, `/p/${uid}/approvals?done=A-1%20approved`, { headers: { cookie } })).body).toContain(
      `href="/settings?live=0&amp;back=${encodeURIComponent(`/p/${uid}/approvals`)}"`,
    );
    // Turning it off forgets the cookie.
    const unset = await get(ui.port, `/settings?live=0&back=/`, { headers: { cookie } });
    expect(String((unset.headers['set-cookie'] as string[])[0])).toContain('pb_live=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  });

  it('writes relative times in plain English', () => {
    const now = Date.parse('2026-12-18T12:00:00Z');
    expect(ago('2026-12-18T11:59:30Z', now)).toBe('just now');
    expect(ago('2026-12-18T11:59:00Z', now)).toBe('1 minute ago');
    expect(ago('2026-12-18T09:00:00Z', now)).toBe('3 hours ago');
    expect(ago('2026-12-16T12:00:00Z', now)).toBe('2 days ago');
    expect(ago('2026-11-01T12:00:00Z', now)).toBe(when('2026-11-01T12:00:00Z'));
  });

  it('folds the agent instruction files away on the memory page', async () => {
    const body = (await get(ui.port, `/p/${uid}/memory`)).body;
    expect(body).toMatch(/<details class="card"><summary>Agent instruction files \(3\)/);
    const table = body.slice(0, body.indexOf('<details'));
    expect(table).not.toContain('CLAUDE.md');
  });

  it('shows token use: what ProjectBrain gave agents, and only savings that can be proven', async () => {
    let overview = (await get(ui.port, `/p/${uid}`)).body;
    // No metric tiles: the overview shows the work itself.
    expect(overview).not.toContain('class="stats"');
    expect(overview).toContain('<div class="board work">');
    expect(overview).toContain('Not measured yet. From now on each <code>pb_get_context</code> call and each session-start text is counted.');
    // The fixture's 18 KB README reaches the context only as a title, so it saves nothing.
    expect(overview).toMatch(/Right now one full context is about [\d,]+ tokens and provably saves nothing\./);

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
    expect(overview).toContain('tokens ProjectBrain gave agents: 2 contexts, 1 session-start text.');
    expect(overview).toContain('tokens provably saved so far.');
    expect(overview).toContain('1 earlier measurement counted files the agent saw only a title or a name of.');
    expect(overview).toMatch(/Last measured .+; counted since .+\./);
    expect(overview).not.toContain('26,000');

    const details = (await get(ui.port, `/p/${uid}/savings`)).body;
    expect(details).toContain('How it is measured');
    expect(details).toContain('about 4 characters per token');
    expect(details).toContain('a README whose title was shown');
    expect(details).toContain('<td>codex</td>');
    expect(details).toContain('<td>claude-code</td>');
    expect(details).toContain('<td>Session start</td>');
    expect((await get(ui.port, '/')).body).not.toMatch(/tokens saved/);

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
    const bigView = (await get(ui.port, `/p/${bigUid}`)).body;
    expect(bigView).toContain(saved.toLocaleString('en-US'));
    expect(bigView).toContain('tokens saved: files the agents did not have to open.');
    expect(bigView).toMatch(/saves about [\d,]+ by standing in for: <code>package\.json<\/code>/);
    expect((await get(ui.port, '/')).body).toMatch(/<strong>\d+%<\/strong> tokens saved/);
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
    expect((await get(ui.port, `/p/${uid}`, { headers: { 'accept-language': 'de-DE,fr;q=0.8' } })).body).toContain('<html lang="en"');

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
    // Settings also show the running dashboard, where data lives and each project's database.
    expect(settings).toContain('Active services');
    expect(settings).toContain('read-only');
    expect(settings).toContain(`PID ${process.pid}`);
    expect(settings).toContain(join(root, '.projectbrain', 'brain.db').replace(/\\/g, '\\'));
    expect(settings).toMatch(/\d+ migrations/);
    expect(settings).toMatch(/<div class="counts"><span>\d+ events<\/span><span>1 tasks<\/span>/);
    // Each project shows its record language: English until someone sets one.
    expect(settings).toContain('<th>Record language</th>');
    expect(settings).toContain('English (default)');
    const ctx = openProject(root);
    try {
      setRecordLanguage(ctx, 'tr', 'cli:user');
    } finally {
      ctx.close();
    }
    const after = (await get(ui.port, '/settings?back=/')).body;
    expect(after).toContain('Turkish <span class="ref">tr</span>');
    expect(after).toContain('projectbrain language tr');
  });

  it('forces the theme with data-theme and otherwise follows the system', async () => {
    const css = (await get(ui.port, '/style.css')).body;
    expect(css).toContain(':root:not([data-theme="light"])');
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toContain('@media (min-width: 1500px)');
    // Lucide icons are inline SVG: no scripts, no style attributes, hidden from screen readers.
    const page = (await get(ui.port, `/p/${uid}`, { headers: { cookie: 'pb_theme=dark' } })).body;
    const svgs = [...page.matchAll(/<svg[\s\S]*?<\/svg>/g)].map((x) => x[0]);
    expect(svgs.length).toBeGreaterThan(8);
    for (const svg of svgs) {
      expect(svg).toContain('aria-hidden="true"');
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
    expect(board).toContain(`<form class="board-filter" method="get" action="/p/${uid}/tasks" role="search">`);
    const billing = (await get(ui.port, `/p/${uid}/tasks?q=billing`)).body;
    expect(cardsIn(billing, 'ready')).toBe(6);
    expect(billing).toContain('value="billing"');
    expect(billing).toContain('6 of 25 tasks match');
    expect(billing).toContain(`<a class="clear" href="/p/${uid}/tasks">`);
    expect(cardsIn((await get(ui.port, `/p/${uid}/tasks?q=T-3`)).body, 'ready')).toBe(1);
    expect((await get(ui.port, `/p/${uid}/tasks?q=zzqq`)).body).toContain('No task matches');
    // Values the page did not offer are ignored, not echoed or refused.
    const odd = await get(ui.port, `/p/${uid}/tasks?phase=P-99&by=${encodeURIComponent('<x>')}&ready=abc&review=yes`);
    expect(odd.status).toBe(200);
    expect(cardsIn(odd.body, 'ready')).toBe(10);
    expect(odd.body).not.toContain('&lt;x&gt;');
    expect((await get(ui.port, `/p/${uid}/tasks`, { headers: { cookie: 'pb_lang=tr' } })).body).toContain('10 tane daha yükle (15 kaldı)');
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
    expect(r.body).toContain(`href="/p/${uid}/questions#Q-1"`);
    expect(r.body).toContain(`href="/p/${uid}/notes#H-1"`);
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
    expect(shape(CATALOGS.tr)).toEqual(shape(CATALOGS.en));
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
        approve: (c, id, code) => approve(c, id, { channel: 'ui-session', code, actor: 'ui:user' }),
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

  it('holds live refresh while a signed-in person decides, so a selection is not lost', async () => {
    const anonymous = await send(ui.port, `/p/${uid}/approvals`, { headers: { cookie: 'pb_live=1' } });
    expect(anonymous.body).toContain('<meta http-equiv="refresh" content="10">');
    const cookie = `${await signIn()}; pb_live=1`;
    for (const path of [`/p/${uid}/approvals`, `/p/${uid}`]) {
      const body = (await send(ui.port, path, { headers: { cookie } })).body;
      expect(body).toContain('name="challenge"');
      expect(body).not.toContain('http-equiv="refresh"');
      expect(body).toContain('<a class="live held"');
    }
    // Pages without a decision form still refresh.
    expect((await send(ui.port, `/p/${uid}/tasks`, { headers: { cookie } })).body).toContain('http-equiv="refresh"');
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
    const fields: Array<[string, string]> = [['challenge', challengeOf(first.body)], ['confirmed', 'yes'], ['ref', 'A-1'], ['ref', 'A-2'], ['ref', 'A-3'], ['approve', 'selected']];
    expect(location(await post(cookie, fields))).toContain('3 requests approved: A-1, A-2, A-3');
    expect(decision('R-1')).toMatchObject({ status: 'approved', confirmationChannel: 'ui-session' });
    expect(decision('D-2').status).toBe('approved');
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
