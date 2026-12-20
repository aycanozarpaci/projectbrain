/** Width classes for bars: the CSP forbids inline styles, so widths come from classes w0..w100. */
const WIDTHS = Array.from({ length: 21 }, (_, i) => `.w${i * 5} { width: ${i * 5}%; }`).join('\n');

/*
 * The design language is described in DESIGN.md at the repository root. In short:
 *   rail  - every project as a rounded-square avatar on a light strip;
 *   pnav  - the project menu, icon and label rows, the current one on a neutral fill;
 *   main  - breadcrumbs and search, a bold title, then lanes of white cards.
 * Each board lane is tinted with its status colour (--hue); cards and their progress bars pick it up.
 * Blue stays the one accent for links, buttons and focus.
 */
const LIGHT = `
  --backdrop: #dfe4ec; --glow-a: rgba(58, 91, 255, .34); --glow-b: rgba(147, 76, 255, .22); --glow-c: rgba(14, 165, 233, .10);
  --canvas: #f8f9fb; --panel: #ffffff; --pnav: #ffffff; --lane: #f1f3f7; --sunken: #f2f4f7; --hover: #eef1f6;
  --ink: #0e1424; --ink-2: #39435a; --muted: #69728a; --faint: #a0a7b8; --line: #e8ebf0; --line-strong: #d5dae3; --card-line: #e6e9f0;
  --accent: #3a5bff; --accent-2: #7a4dff; --accent-ink: #ffffff; --accent-soft: #edf1ff; --accent-text: #2a46e6;
  --ok: #15803d; --ok-soft: #e7f7ec; --warn: #b45309; --warn-soft: #fdf3e1; --warn-line: #f2c27a;
  --bad: #c62f2f; --bad-soft: #fdeceb; --info: #6d4fd1; --info-soft: #f1edfd;
  --code: #f3f5f8; --bar-without: #d1d5db; --bar-with: #16a34a;
  --rail: #121633; --rail-2: #1a1f45; --rail-ink: rgba(255, 255, 255, .62); --rail-hover: rgba(255, 255, 255, .09); --rail-line: rgba(255, 255, 255, .10);
  --bubble: #ffffff; --chat-bg: #f1f3f7;
  --shadow: 0 1px 2px rgba(14, 20, 36, .06), 0 1px 1px rgba(14, 20, 36, .03);
  --shadow-lift: 0 14px 28px -10px rgba(14, 20, 36, .22), 0 2px 4px rgba(14, 20, 36, .05);
  --shadow-window: 0 40px 80px -28px rgba(18, 22, 51, .35), 0 0 0 1px rgba(18, 22, 51, .07);
  --s-backlog: #7c5cdb; --s-ready: #2f6fe4; --s-in_progress: #e8770e; --s-in_review: #0b98b3; --s-done: #1e9a52; --s-blocked: #d93a3a;
  --lane-mix: #ffffff; --lane-amt: 11%; --hue-ink-mix: #000000; --hue-ink-amt: 70%;
  --aura-a: rgba(58, 91, 255, .11); --aura-b: rgba(255, 138, 76, .09); --aura-c: rgba(147, 76, 255, .07); --surface-hi: rgba(255, 255, 255, 0); --edge-hi: rgba(255, 255, 255, .7);
`;
const DARK = `
  --backdrop: #040507; --glow-a: rgba(96, 104, 255, .42); --glow-b: rgba(217, 70, 239, .20); --glow-c: rgba(14, 165, 233, .08);
  --canvas: #0c0e12; --panel: #161920; --pnav: #101217; --lane: #12141a; --sunken: #14171d; --hover: #1c2029;
  --ink: #f2f4f8; --ink-2: #c8cdd8; --muted: #8e96a7; --faint: #5f6778; --line: #1f232b; --line-strong: #2e333e; --card-line: #252a33;
  --accent: #8197ff; --accent-2: #b18cff; --accent-ink: #0a0c14; --accent-soft: #1b2145; --accent-text: #a6b4ff;
  --ok: #5fd38d; --ok-soft: #13261b; --warn: #f0b955; --warn-soft: #2a2211; --warn-line: #6e5520;
  --bad: #f28b82; --bad-soft: #321819; --info: #b5a3f7; --info-soft: #221c38;
  --code: #101217; --bar-without: #343a44; --bar-with: #4ade80;
  --rail: #07080b; --rail-2: #0b0d12; --rail-ink: rgba(255, 255, 255, .55); --rail-hover: rgba(255, 255, 255, .07); --rail-line: rgba(255, 255, 255, .07);
  --bubble: #1b1e26; --chat-bg: #101217;
  --shadow: 0 1px 2px rgba(0, 0, 0, .5);
  --shadow-lift: 0 16px 32px -12px rgba(0, 0, 0, .8), 0 0 0 1px rgba(255, 255, 255, .04);
  --shadow-window: 0 40px 100px -30px rgba(0, 0, 0, .9), 0 0 0 1px rgba(255, 255, 255, .07);
  --s-backlog: #a78bfa; --s-ready: #6ea0ff; --s-in_progress: #fb9a4b; --s-in_review: #2fc6dd; --s-done: #4fd486; --s-blocked: #f47c7c;
  --lane-mix: #0c0e12; --lane-amt: 12%; --hue-ink-mix: #ffffff; --hue-ink-amt: 88%;
  --aura-a: rgba(124, 104, 255, .24); --aura-b: rgba(56, 189, 248, .09); --aura-c: rgba(217, 70, 239, .10); --surface-hi: rgba(255, 255, 255, .045); --edge-hi: rgba(255, 255, 255, .06);
`;

/** The bundled typeface (fonts.ts), served by the dashboard itself. */
const FACES = [400, 500, 600, 700]
  .map((w) => `@font-face { font-family: "Be Vietnam Pro"; font-style: normal; font-weight: ${w}; font-display: swap; src: url("/fonts/${w}.woff2") format("woff2"); }`)
  .join('\n');

/** The dashboard's only stylesheet, served as /style.css (the CSP forbids inline styles). */
export const STYLE = `
${FACES}
:root { ${LIGHT} color-scheme: light dark; }
/* The theme follows the system unless the settings force one (data-theme on <html>). */
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${DARK} } }
:root[data-theme="dark"] { ${DARK} color-scheme: dark; }
:root[data-theme="light"] { color-scheme: light; }

* { box-sizing: border-box; }
html, body { margin: 0; }
body { min-height: 100vh; color: var(--ink); font: 14px/1.55 "Be Vietnam Pro", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif; letter-spacing: -.003em; -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
  background: radial-gradient(1100px 620px at 88% -12%, var(--glow-a), transparent 62%), radial-gradient(900px 560px at -8% 108%, var(--glow-b), transparent 60%), radial-gradient(700px 420px at 40% 120%, var(--glow-c), transparent 60%), var(--backdrop);
  background-attachment: fixed; }
a { color: var(--accent-text); text-decoration: none; }
a:hover { text-decoration: underline; text-underline-offset: 3px; }
a:focus-visible, button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }
code, pre { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 12.5px; font-variant-ligatures: none; letter-spacing: 0; }
code { background: var(--code); border: 1px solid var(--line); padding: 1px 6px; border-radius: 6px; }
pre { background: var(--code); border: 1px solid var(--line); padding: 10px 14px; border-radius: 10px; overflow-x: auto; white-space: pre-wrap; word-break: break-word; margin: 8px 0; }
svg.i { width: 16px; height: 16px; flex: none; vertical-align: -3px; }
h1 { font-size: 28px; line-height: 1.2; font-weight: 700; margin: 0; letter-spacing: -.028em; overflow-wrap: anywhere; }
h2 { display: flex; align-items: center; gap: 8px; font-size: 15.5px; font-weight: 650; letter-spacing: -.012em; margin: 30px 0 12px; }
h2 svg.i { color: var(--muted); }
h3 { font-size: 14px; font-weight: 650; margin: 16px 0 6px; }
p { margin: 0 0 10px; }
.muted { color: var(--muted); }
.small { font-size: 13px; }
.grow { flex: 1; min-width: 0; }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
.ref { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 12px; color: var(--muted); white-space: nowrap; letter-spacing: 0; }
.empty { color: var(--muted); padding: 22px; border: 1.5px dashed var(--line-strong); border-radius: 14px; text-align: center; }
.hint { color: var(--muted); font-size: 12.5px; margin: 0; }
mark { background: var(--warn-soft); color: var(--ink); border-radius: 3px; padding: 0 2px; }
:target { outline: 2px solid var(--accent); outline-offset: 2px; }
ul.plain { margin: 4px 0; padding-left: 20px; }
details summary { cursor: pointer; color: var(--accent-text); }

/* ---- Frame: the whole dashboard is one window floating on a lit backdrop ---- */
.app { display: grid; grid-template-columns: 76px minmax(0, 1fr); min-height: 100vh; }
.frame { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-rows: 1fr auto; min-width: 0;
  background: radial-gradient(760px 340px at 72% -140px, var(--aura-a), transparent 72%), radial-gradient(620px 300px at 30% -160px, var(--aura-c), transparent 70%), radial-gradient(520px 260px at 100% 30%, var(--aura-b), transparent 70%), var(--canvas); }
.content, .frame > .note { grid-column: 2; min-width: 0; }
@media (min-width: 861px) {
  body { padding: 22px; }
  .app { height: calc(100vh - 44px); min-height: 0; border-radius: 26px; overflow: hidden; box-shadow: var(--shadow-window); }
  .frame { height: 100%; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; }
  .app { grid-template-rows: minmax(0, 1fr); }
  .app > nav.rail { height: 100%; }
  .frame > .pnav { height: calc(100vh - 44px); }
}

/* Rail: a deep navy strip with every project as a rounded square; the current one is ringed. */
nav.rail { position: sticky; top: 0; height: 100vh; display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 16px 0; background: linear-gradient(180deg, var(--rail-2), var(--rail)); color: var(--rail-ink); overflow-y: auto; scrollbar-width: none; }
.rail .logo { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 14px; background: linear-gradient(135deg, var(--accent), var(--accent-2)); color: #fff; box-shadow: 0 8px 20px -6px color-mix(in srgb, var(--accent) 70%, transparent), inset 0 1px 0 rgba(255, 255, 255, .25); }
.rail .logo svg.i { width: 23px; height: 23px; vertical-align: 0; }
.rail .logo:hover { text-decoration: none; filter: brightness(1.1); }
.rail-list { list-style: none; margin: 4px 0 0; padding: 14px 0 0; border-top: 1px solid var(--rail-line); display: grid; gap: 12px; justify-items: center; width: 52px; }
.rail-list a { position: relative; display: block; border-radius: 13px; }
.rail-list a::before { content: ""; position: absolute; left: -16px; top: 50%; width: 4px; height: 0; border-radius: 0 4px 4px 0; background: #fff; transform: translateY(-50%); transition: height .18s; }
.rail-list a:hover::before { height: 14px; }
.rail-list a.current::before { height: 30px; }
.rail-list a .av { transition: transform .18s, border-radius .18s; }
.rail-list a:hover .av { transform: translateY(-1px); }
.rail-list a.current .av { box-shadow: 0 0 0 2px var(--rail), 0 0 0 4px rgba(255, 255, 255, .9); }
.rail-list a.missing .av { opacity: .4; }
.rail-list a:hover { text-decoration: none; }
.av.rail { width: 42px; height: 42px; font-size: 16px; border-radius: 13px; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .2); }
.rail-list .badge { position: absolute; right: -7px; top: -6px; border: 2px solid var(--rail); background: #ef4444; color: #fff; }
.rail-foot { margin-top: auto; display: grid; gap: 6px; justify-items: center; padding-top: 12px; border-top: 1px solid var(--rail-line); width: 52px; }
.rail-foot a { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; color: var(--rail-ink); }
.rail-foot a svg.i { width: 19px; height: 19px; vertical-align: 0; }
.rail-foot a:hover { background: var(--rail-hover); color: #fff; text-decoration: none; }
/* One theme button: it shows the theme it switches to. Following the system, CSS picks the link. */
.rail-foot a.theme-toggle.sys-dark { display: none; }
@media (prefers-color-scheme: dark) { .rail-foot a.theme-toggle.sys-light { display: none; } .rail-foot a.theme-toggle.sys-dark { display: grid; } }

/* Avatars: colour from the project or agent id (av0..av7), names in the same colour (c0..c7). */
.av { display: inline-grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: 50%; color: #fff; font-weight: 650; font-size: 14px; line-height: 1; letter-spacing: 0; }
.av.sm { width: 28px; height: 28px; font-size: 12px; }
.av.xs { width: 22px; height: 22px; font-size: 10.5px; }
.av.md { width: 38px; height: 38px; font-size: 16px; border-radius: 11px; }
.av.lg { width: 48px; height: 48px; font-size: 19px; }
.av0 { background: linear-gradient(135deg, #f0838a, #d9566b); } .av1 { background: linear-gradient(135deg, #f5a54f, #df7a1f); } .av2 { background: linear-gradient(135deg, #6cc25a, #3f9a3a); } .av3 { background: linear-gradient(135deg, #43b6ec, #1f84c4); }
.av4 { background: linear-gradient(135deg, #4cc9c2, #239a9a); } .av5 { background: linear-gradient(135deg, #6f9df0, #3f6fd0); } .av6 { background: linear-gradient(135deg, #a88cf0, #7a5ad6); } .av7 { background: linear-gradient(135deg, #ef7fb8, #cf4f92); }
.c0 { color: #cc5a60; } .c1 { color: #c47a25; } .c2 { color: #4a8f3b; } .c3 { color: #1f88bd; }
.c4 { color: #2c9497; } .c5 { color: #4a7cc2; } .c6 { color: #7d62c6; } .c7 { color: #c2558a; }
.badge { display: inline-block; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px; background: var(--accent); color: var(--accent-ink); font-size: 11.5px; font-weight: 700; line-height: 16px; text-align: center; font-variant-numeric: tabular-nums; }
/* Agents with a known brand show its mark (brands.ts) in a tile of the brand colour. */
.av.brand { background: var(--b, #20242c); color: #fff; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .14); }
.av.brand svg { width: 58%; height: 58%; }
.brand-claude { --b: #d97757; } .brand-codex { --b: #0d0f14; } .brand-cursor { --b: #000000; } .brand-gemini { --b: linear-gradient(135deg, #4c8df6, #9b72f2); }
.brand-copilot { --b: #000000; } .brand-windsurf { --b: #0b100f; } .brand-cline { --b: #18181b; } .brand-deepseek { --b: #5786fe; }
.brand-mistral { --b: #fa520f; } .brand-ollama { --b: #000000; } .brand-perplexity { --b: #1fb8cd; }
/* Working now: a green dot that pulses, on the card, its footer and the agents panel. */
.pulse { position: relative; display: inline-block; width: 8px; height: 8px; flex: none; border-radius: 50%; background: #22c55e; }
.pulse::after { content: ""; position: absolute; inset: 0; border-radius: 50%; background: #22c55e; animation: pb-pulse 1.6s ease-out infinite; }
@keyframes pb-pulse { 0% { transform: scale(1); opacity: .75; } 100% { transform: scale(2.9); opacity: 0; } }
.task.on-it { border-color: color-mix(in srgb, #22c55e 55%, var(--card-line)); box-shadow: 0 0 0 3px color-mix(in srgb, #22c55e 16%, transparent), var(--shadow); }
.task-foot .working { margin-left: auto; display: inline-flex; align-items: center; gap: 7px; padding: 2px 9px 2px 8px; border-radius: 999px; background: color-mix(in srgb, #22c55e 14%, var(--panel)); color: var(--ok); font-size: 11.5px; font-weight: 650; white-space: nowrap; }
.person-now { display: flex; align-items: center; gap: 7px; margin-top: 3px; min-width: 0; color: var(--ink-2); font-size: 12.5px; }
.person-now:hover { text-decoration: none; color: var(--ink); }
.person-now .now-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The project's agents next to the page title, overlapping like a team row. */
.crew { display: flex; align-items: center; padding-left: 8px; }
.crew .av { margin-left: -8px; box-shadow: 0 0 0 2.5px var(--canvas); }
.crew .av.more { background: var(--sunken); color: var(--ink-2); font-size: 11.5px; }

/* Project menu. */
.pnav { grid-row: 1 / span 2; width: 256px; position: sticky; top: 0; height: 100vh; overflow-y: auto; scrollbar-width: none; background: var(--pnav); border-right: 1px solid var(--line); padding: 16px 14px; display: flex; flex-direction: column; }
.pnav-spot { position: relative; overflow: hidden; display: grid; gap: 2px; margin-top: auto; padding: 16px 16px 15px; border-radius: 18px; color: #fff; isolation: isolate;
  background: radial-gradient(140px 120px at 0% 0%, rgba(132, 160, 255, .95), transparent 70%), radial-gradient(180px 140px at 100% 100%, rgba(214, 92, 255, .9), transparent 70%), linear-gradient(140deg, #3b46e6, #7a3ff0);
  box-shadow: 0 20px 36px -18px rgba(88, 70, 255, .75), inset 0 1px 0 rgba(255, 255, 255, .28); }
.pnav-spot::after { content: ""; position: absolute; inset: auto -30% -60% auto; width: 160px; height: 160px; border-radius: 50%; background: radial-gradient(circle, rgba(255, 255, 255, .22), transparent 65%); z-index: -1; }
.pnav-spot:hover { text-decoration: none; filter: brightness(1.06); }
.pnav-spot .spot-icon { display: grid; place-items: center; width: 32px; height: 32px; margin-bottom: 10px; border-radius: 10px; background: rgba(255, 255, 255, .18); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .3); }
.pnav-spot .spot-icon svg.i { width: 17px; height: 17px; vertical-align: 0; }
.pnav-spot .spot-title { font-size: 12.5px; font-weight: 600; opacity: .85; }
.pnav-spot strong { font-size: 26px; font-weight: 700; line-height: 1.15; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
.pnav-spot .spot-label { font-size: 12px; line-height: 1.4; opacity: .82; }
.pnav-list { margin-bottom: 18px; }
.pnav-head { display: flex; align-items: center; gap: 11px; padding: 10px; margin: 0 0 6px; border: 1px solid var(--card-line); border-radius: 14px; background: linear-gradient(180deg, var(--surface-hi), transparent), var(--canvas); color: var(--ink); box-shadow: inset 0 1px 0 var(--edge-hi); }
.pnav-head:hover { text-decoration: none; border-color: var(--line-strong); }
.pnav-name { display: grid; min-width: 0; }
.pnav-name strong { font-size: 14.5px; font-weight: 650; letter-spacing: -.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pnav-name span { color: var(--muted); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pnav-label { margin: 20px 10px 6px; color: var(--faint); font-size: 11.5px; font-weight: 600; letter-spacing: .01em; }
.pnav ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.pnav li a { position: relative; display: flex; align-items: center; gap: 11px; height: 38px; padding: 0 11px; border-radius: 11px; color: var(--ink-2); font-weight: 500; }
.pnav li a svg.i { width: 17px; height: 17px; color: var(--muted); }
.pnav li a:hover { background: var(--hover); color: var(--ink); text-decoration: none; }
.pnav li a.current { background: var(--accent-soft); color: var(--accent-text); font-weight: 600; }
.pnav li a.current svg.i { color: var(--accent-text); }
.pnav .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pnav .count { min-width: 22px; padding: 0 7px; border-radius: 10px; background: var(--sunken); color: var(--muted); font-size: 11.5px; font-weight: 650; line-height: 20px; text-align: center; font-variant-numeric: tabular-nums; }
.pnav li a.current .count { background: color-mix(in srgb, var(--accent) 16%, var(--panel)); color: var(--accent-text); }
.pnav .count.attn, .pnav li a.current .count.attn { background: #ef4444; color: #fff; }

/* Main column. */
.topbar { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; min-height: 64px; padding: 12px 36px; background: color-mix(in srgb, var(--canvas) 45%, transparent); backdrop-filter: blur(14px) saturate(1.5); }
.crumbs { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; white-space: nowrap; overflow: hidden; }
.crumbs a { color: var(--muted); }
.crumbs a:hover { color: var(--ink); text-decoration: none; }
.crumbs span[aria-current] { color: var(--ink); font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.crumbs svg.sep { width: 14px; height: 14px; opacity: .5; vertical-align: 0; }
form.search { display: flex; align-items: center; gap: 6px; }
a.live { display: inline-flex; align-items: center; gap: 7px; height: 38px; padding: 0 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--panel); color: var(--ink-2); font-size: 13px; font-weight: 600; text-decoration: none; white-space: nowrap; box-shadow: var(--shadow); }
a.live:hover { color: var(--ink); border-color: var(--line-strong); text-decoration: none; }
a.live svg.i { width: 15px; height: 15px; }
a.live .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
a.live.on { border-color: color-mix(in srgb, var(--ok) 45%, var(--line)); color: var(--ok); }
a.live.on .dot { background: var(--ok); box-shadow: 0 0 0 4px color-mix(in srgb, var(--ok) 22%, transparent); }
a.live.held { border-color: var(--warn); color: var(--warn); }
a.live.held .dot { background: var(--warn); }
form.search .field { position: relative; display: flex; align-items: center; }
form.search .field svg.i { position: absolute; left: 12px; color: var(--muted); pointer-events: none; }
form.search input { font: inherit; width: 19em; max-width: 100%; height: 38px; padding: 0 12px 0 38px; border: 1px solid var(--line); border-radius: 12px; background: var(--panel); color: var(--ink); box-shadow: var(--shadow); }
form.search input::placeholder { color: var(--faint); }
form.search input:focus { outline: 2px solid var(--accent); outline-offset: -1px; border-color: transparent; }
form.search button { font: inherit; font-weight: 600; height: 38px; padding: 0 16px; border-radius: 12px; border: 0; background: var(--ink); color: var(--canvas); cursor: pointer; }
form.search button:hover { filter: brightness(1.15); }
.page { padding: 6px 36px 44px; }
.content.wide .page { max-width: 1240px; }
.page-head { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 18px; margin-bottom: 24px; }
.page-head .sub { margin: 6px 0 0; color: var(--muted); font-size: 13.5px; }
.frame > .note { margin: 0; padding: 14px 36px 22px; color: var(--faint); font-size: 12px; }

/* ---- Building blocks ---- */
.card { background: linear-gradient(180deg, var(--surface-hi), transparent 60%), var(--panel); border: 1px solid var(--card-line); border-radius: 16px; padding: 16px 18px; margin-bottom: 12px; box-shadow: var(--shadow); }
.card > :first-child { margin-top: 0; }
.card > :last-child { margin-bottom: 0; }
.card.flush { padding: 0; overflow: hidden; }
.card.flush > .hint { padding: 10px 16px 12px; border-top: 1px solid var(--line); background: var(--sunken); }
.card.attn { border-color: var(--warn-line); box-shadow: var(--shadow), inset 3px 0 0 var(--warn); }
.card.prose p { max-width: 75ch; }
.card .text { white-space: pre-wrap; overflow-wrap: anywhere; }
.flash { box-shadow: inset 3px 0 0 var(--ok); }
.flash.bad { box-shadow: inset 3px 0 0 var(--bad); }
.stack { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); align-items: start; }
.stack > .card { margin: 0; }

/* Lists of items (inbox rows, tasks, search hits). */
ul.list { list-style: none; margin: 0; padding: 0; }
ul.list > li + li { border-top: 1px solid var(--line); }
.item { display: flex; align-items: flex-start; gap: 12px; padding: 11px 16px; color: var(--ink); }
.item.link:hover { background: var(--hover); text-decoration: none; }
.item > .dot { margin-top: 7px; }
.item > .pill, .item > .kind { margin-top: 1px; }
.item-body { flex: 1; min-width: 0; }
.item-top { display: flex; align-items: baseline; gap: 8px; }
.item-title { font-weight: 500; overflow-wrap: anywhere; }
.item-sub { color: var(--muted); font-size: 12.5px; margin-top: 2px; }
.item .hint { margin-top: 6px; }
.kind { color: var(--muted); font-size: 12px; white-space: nowrap; }
.glyph { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; flex: none; background: var(--sunken); color: var(--muted); }
.glyph.attn { background: var(--warn-soft); color: var(--warn); }

/* Status chips: soft tint, dot, sentence case. */
.pill { display: inline-flex; align-items: center; gap: 5px; padding: 1px 8px; border-radius: 6px; font-size: 12px; font-weight: 600; line-height: 18px; background: var(--sunken); color: var(--muted); white-space: nowrap; }
.pill::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.pill.active, .pill.done, .pill.approved, .pill.answered, .pill.ok { background: var(--ok-soft); color: var(--ok); }
.pill.proposed, .pill.pending, .pill.in_review, .pill.warn, .pill.open { background: var(--warn-soft); color: var(--warn); }
.pill.stale, .pill.blocked, .pill.rejected, .pill.error, .pill.mandatory { background: var(--bad-soft); color: var(--bad); }
.pill.in_progress, .pill.ready { background: var(--accent-soft); color: var(--accent-text); }
.pill.backlog, .pill.note { background: var(--info-soft); color: var(--info); }
/* Task statuses: one hue each, the same on pills, dots, lanes and progress bars. */
.backlog { --hue: var(--s-backlog); } .ready { --hue: var(--s-ready); } .in_progress { --hue: var(--s-in_progress); }
.in_review { --hue: var(--s-in_review); } .done { --hue: var(--s-done); } .blocked { --hue: var(--s-blocked); }
.pill.backlog, .pill.ready, .pill.in_progress, .pill.in_review, .pill.done, .pill.blocked { background: color-mix(in srgb, var(--hue) 14%, var(--panel)); color: color-mix(in srgb, var(--hue) var(--hue-ink-amt), var(--hue-ink-mix)); }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--hue, var(--muted)); flex: none; }

/* ---- Overview: lanes of current work, one side panel ---- */
.cols { display: grid; gap: 24px; }
@media (min-width: 1180px) { .cols { grid-template-columns: minmax(0, 1fr) minmax(300px, 340px); align-items: start; } }
.section-head { display: flex; align-items: center; gap: 12px; margin: 26px 0 12px; }
.section-head h2 { margin: 0; }
.section-head a { margin-left: auto; font-size: 13px; font-weight: 500; }
.cols > .main-col > .section-head:first-child { margin-top: 0; }
.board.work { grid-auto-columns: minmax(230px, 1fr); }
.panel { background: linear-gradient(180deg, var(--surface-hi), transparent 40%), var(--panel); border: 1px solid var(--card-line); border-radius: 18px; box-shadow: var(--shadow); overflow: hidden; }
.panel > section { padding: 16px 18px; }
.panel > section + section { border-top: 1px solid var(--line); }
.panel h2 { margin: 0 0 10px; font-size: 13.5px; }
.panel h2 svg.i { width: 15px; height: 15px; }
.panel .card { border: 0; border-radius: 0; padding: 0; margin: 0; background: none; box-shadow: none; }
.panel .card.attn { padding: 10px 12px; border-radius: 10px; background: var(--warn-soft); }
.panel ul.people li { padding: 8px 0; }
.panel .card-foot { padding: 8px 0 0; border-top: 0; }
.attention { margin: 0 0 20px; }
.attention .card { margin: 0; }

/* Agents as people. */
ul.people { list-style: none; margin: 0; padding: 0; }
ul.people li { display: flex; gap: 12px; padding: 12px 16px; }
ul.people li + li { border-top: 1px solid var(--line); }
.person { flex: 1; min-width: 0; }
.person-top { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 8px; }
.person-top strong { white-space: nowrap; }
.person .seen { color: var(--muted); font-size: 12px; white-space: nowrap; }
.person-sub { color: var(--muted); font-size: 12.5px; }

/* ---- Projects as chats ---- */
ul.chats { list-style: none; margin: 0; padding: 0; background: var(--panel); border: 1px solid var(--card-line); border-radius: 18px; overflow: hidden; box-shadow: var(--shadow); }
ul.chats li + li { border-top: 1px solid var(--line); }
.chat { display: flex; gap: 14px; align-items: center; padding: 14px 18px; color: var(--ink); }
.chat:hover { background: var(--hover); text-decoration: none; }
.chat-body { flex: 1; min-width: 0; display: grid; gap: 2px; }
.chat-top, .chat-bottom { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.chat-name { font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat .time { color: var(--muted); font-size: 12px; white-space: nowrap; }
.chat .preview { color: var(--ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; color: var(--muted); font-size: 12px; }
.chat-meta strong { color: var(--ink-2); }
.chat-meta .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }

/* ---- Board: lanes tinted with their status colour, white cards ---- */
.board { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(250px, 1fr); gap: 14px; align-items: start; overflow-x: auto; padding-bottom: 8px; }
:where(.col) { --hue: var(--muted); }
.col { background: color-mix(in srgb, var(--hue) var(--lane-amt), var(--lane-mix)); border: 1px solid color-mix(in srgb, var(--hue) 22%, transparent); border-radius: 20px; padding: 10px; min-width: 0; }
.col h3 { display: flex; align-items: center; gap: 9px; margin: 2px 2px 12px; font-size: 14px; font-weight: 650; letter-spacing: -.01em; color: var(--ink); }
.col-icon { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 8px; background: color-mix(in srgb, var(--hue) 16%, var(--panel)); color: color-mix(in srgb, var(--hue) var(--hue-ink-amt), var(--hue-ink-mix)); }
.col-icon svg.i { width: 14px; height: 14px; stroke-width: 2.4; vertical-align: 0; }
.col h3 .count { margin-left: auto; min-width: 26px; padding: 0 8px; border-radius: 11px; background: color-mix(in srgb, var(--hue) 18%, var(--panel)); color: color-mix(in srgb, var(--hue) var(--hue-ink-amt), var(--hue-ink-mix)); font-size: 12px; font-weight: 700; line-height: 22px; text-align: center; font-variant-numeric: tabular-nums; }
.col-empty { margin: 0; padding: 22px 10px; border: 1.5px dashed color-mix(in srgb, var(--hue) 30%, transparent); border-radius: 14px; color: color-mix(in srgb, var(--hue) 45%, var(--muted)); font-size: 13px; text-align: center; }
.idle { position: relative; overflow: hidden; display: grid; justify-items: center; gap: 8px; padding: 52px 24px 48px; border: 1px solid var(--card-line); border-radius: 22px; text-align: center;
  background: radial-gradient(420px 220px at 50% -40px, color-mix(in srgb, var(--accent) 18%, transparent), transparent 72%), linear-gradient(180deg, var(--surface-hi), transparent 50%), var(--panel); box-shadow: var(--shadow); }
/* Recent activity: a quiet timeline under the current work. */
.feed { margin-top: 8px; }
.timeline { list-style: none; margin: 0; padding: 6px; background: linear-gradient(180deg, var(--surface-hi), transparent 40%), var(--panel); border: 1px solid var(--card-line); border-radius: 20px; box-shadow: var(--shadow); }
.tl { position: relative; display: flex; align-items: flex-start; gap: 12px; padding: 12px 12px; border-radius: 14px; }
.tl:hover { background: var(--hover); }
.tl + .tl::before { content: ""; position: absolute; left: 23px; top: -12px; height: 16px; width: 2px; border-radius: 1px; background: var(--line); }
.tl .col-icon { flex: none; margin-top: 1px; }
.tl-body { flex: 1; min-width: 0; }
.tl-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; color: var(--ink-2); }
.tl-line .av { margin-right: 2px; }
.tl-line strong { color: var(--ink); font-weight: 600; }
.tl-line a.ref-link { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 12.5px; font-weight: 600; padding: 1px 6px; border-radius: 6px; background: var(--accent-soft); color: var(--accent-text); }
.tl-line a.ref-link:hover { text-decoration: none; filter: brightness(1.05); }
.tl-title { margin-top: 3px; color: var(--muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tl-when { flex: none; color: var(--faint); font-size: 12px; white-space: nowrap; margin-top: 3px; }
.idle-icon { display: grid; place-items: center; width: 56px; height: 56px; margin-bottom: 8px; border-radius: 18px; color: #fff; background: linear-gradient(135deg, var(--accent), var(--accent-2)); box-shadow: 0 14px 28px -10px color-mix(in srgb, var(--accent) 70%, transparent), inset 0 1px 0 rgba(255, 255, 255, .3); }
.idle-icon svg.i { width: 26px; height: 26px; vertical-align: 0; }
.idle h3 { margin: 0; font-size: 18px; font-weight: 650; letter-spacing: -.02em; }
.idle p { margin: 0 0 10px; max-width: 46ch; color: var(--muted); }
.idle a.button.primary { display: inline-flex; align-items: center; gap: 8px; height: 38px; padding: 0 16px; border-radius: 12px; border: 0; background: var(--accent); color: var(--accent-ink); font-weight: 600; box-shadow: 0 10px 20px -10px color-mix(in srgb, var(--accent) 80%, transparent); }
.idle a.button.primary:hover { text-decoration: none; filter: brightness(1.08); }
.col-cards { display: grid; gap: 10px; max-height: min(72vh, 900px); overflow-y: auto; overscroll-behavior: contain; scroll-padding-top: 10px; padding: 1px 1px 2px; scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--hue) 40%, transparent) transparent; }
.col-cards .task { margin-bottom: 0; }
.col-more { display: block; margin: 10px 0 0; padding: 8px; border-radius: 10px; color: color-mix(in srgb, var(--hue) var(--hue-ink-amt), var(--hue-ink-mix)); font-size: 13px; font-weight: 600; text-align: center; }
a.col-more:hover { background: color-mix(in srgb, var(--hue) 14%, transparent); text-decoration: none; }
.board-filter { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 18px; }
.board-filter .field { position: relative; display: flex; align-items: center; flex: 1 1 16em; max-width: 28em; }
.board-filter .field svg.i { position: absolute; left: 12px; color: var(--muted); pointer-events: none; }
.board-filter input[type=search], .board-filter select, .board-filter .toggle { font: inherit; height: 38px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); color: var(--ink); box-shadow: var(--shadow); }
.board-filter input[type=search] { width: 100%; padding: 0 12px 0 36px; }
.board-filter select { padding: 0 10px; max-width: 16em; }
.board-filter input:focus, .board-filter select:focus { outline: 2px solid var(--accent); outline-offset: -1px; border-color: transparent; }
.board-filter .toggle { display: inline-flex; align-items: center; gap: 8px; padding: 0 12px; font-size: 13px; color: var(--ink-2); white-space: nowrap; cursor: pointer; }
.board-filter .toggle input { margin: 0; accent-color: var(--accent); }
.board-filter button { font: inherit; font-weight: 600; height: 38px; padding: 0 16px; border-radius: 10px; border: 0; background: var(--accent); color: var(--accent-ink); cursor: pointer; }
.board-filter button:hover { filter: brightness(1.08); }
.board-filter .clear { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--muted); }
.board-result { margin: -8px 0 14px; }
.task { display: grid; gap: 10px; background: linear-gradient(180deg, var(--surface-hi), transparent 55%), var(--panel); border: 1px solid var(--card-line); border-radius: 14px; padding: 14px 16px; margin-bottom: 10px; color: var(--ink); box-shadow: var(--shadow); transition: box-shadow .18s, border-color .18s, transform .18s; }
.task:last-child { margin-bottom: 0; }
.task:hover { border-color: color-mix(in srgb, var(--hue, var(--accent)) 50%, var(--card-line)); box-shadow: var(--shadow-lift); transform: translateY(-2px); text-decoration: none; }
.task .tags { display: flex; flex-wrap: wrap; gap: 6px; }
.tag { display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border-radius: 6px; font-size: 12px; font-weight: 600; background: var(--sunken); color: var(--ink-2); }
.tag.key { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 11.5px; font-weight: 500; color: var(--muted); border: 1px solid var(--line); background: transparent; }
.tag.phase { background: var(--info-soft); color: var(--info); }
.tag.review { background: var(--warn-soft); color: var(--warn); }
.tag.after { background: var(--accent-soft); color: var(--accent-text); }
.task .title { font-weight: 600; font-size: 14.5px; line-height: 1.4; letter-spacing: -.012em; overflow-wrap: anywhere; }
.task .desc { color: var(--muted); font-size: 13px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.task-progress { display: grid; gap: 6px; }
.tp-top { display: flex; justify-content: space-between; color: var(--muted); font-size: 12px; }
.tp-pct { color: color-mix(in srgb, var(--hue, var(--accent)) var(--hue-ink-amt), var(--hue-ink-mix)); font-weight: 650; font-variant-numeric: tabular-nums; }
.tp-track { display: block; height: 6px; border-radius: 3px; background: color-mix(in srgb, var(--hue, var(--accent)) 16%, var(--panel)); overflow: hidden; }
.tp-fill { display: block; height: 100%; border-radius: 3px; background: var(--hue, var(--accent)); }
.meter { flex: 1; height: 6px; border-radius: 3px; background: var(--line); overflow: hidden; }
.meter .fill { display: block; height: 100%; border-radius: 3px; background: var(--accent); }
.task-foot { display: flex; align-items: center; gap: 8px; padding-top: 10px; border-top: 1px solid var(--line); min-width: 0; }
.task-foot .who { color: var(--ink-2); font-size: 12.5px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-foot .when { display: inline-flex; align-items: center; gap: 4px; color: var(--muted); font-size: 12px; margin-left: auto; white-space: nowrap; }
.task-foot .when svg.i { width: 13px; height: 13px; vertical-align: 0; }
.task .meta { color: var(--muted); font-size: 12px; }

/* ---- Task page: content and a details panel ---- */
.issue { display: grid; gap: 0 24px; }
@media (min-width: 1100px) { .issue { grid-template-columns: minmax(0, 1fr) 300px; align-items: start; } .issue > .details { position: sticky; top: 72px; } }
.details ul.plain { list-style: none; padding: 0; display: grid; gap: 6px; }
.issue-main > h2:first-child, .issue-main > .card:first-child { margin-top: 0; }
.details h2 { margin: 0 0 10px; }
dl.props { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 14px; margin: 0; font-size: 13px; }
dl.props dt { color: var(--muted); }
dl.props dd { margin: 0; overflow-wrap: anywhere; }
.progress { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.progress .track { flex: 1; }
ul.checklist { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 8px; }
ul.checklist li { display: flex; gap: 10px; align-items: flex-start; }
.check { display: inline-grid; place-items: center; flex: none; width: 20px; height: 20px; border-radius: 50%; margin-top: 1px; }
.check svg.i { width: 12px; height: 12px; stroke-width: 3; vertical-align: 0; }
.check.yes { background: var(--ok-soft); color: var(--ok); }
.check.no { background: var(--bad-soft); color: var(--bad); }

/* ---- Handoff notes as messages ---- */
.messages { display: grid; gap: 14px; padding: 16px; background: var(--chat-bg); border: 1px solid var(--line); border-radius: 12px; }
.msg { display: flex; align-items: flex-end; gap: 10px; max-width: 760px; }
.bubble { position: relative; min-width: 0; background: var(--bubble); border-radius: 14px 14px 14px 4px; padding: 8px 12px 6px; box-shadow: var(--shadow); }
.msg-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 2px; }
.msg-head .who { font-size: 13px; }
.chip { display: inline-block; padding: 0 7px; border-radius: 10px; background: var(--accent-soft); color: var(--accent-text); font-size: 12px; font-weight: 600; }
.msg-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.msg-time { margin-top: 4px; text-align: right; color: var(--muted); font-size: 11.5px; }

/* ---- Decisions, questions ---- */
.entry-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-bottom: 8px; }
.entry-head h3 { flex: 1; min-width: 12em; margin: 0; font-size: 15px; }
.entry-foot { color: var(--muted); font-size: 12.5px; margin: 0; }

/* ---- Segmented control (memory filter) ---- */
.segmented { display: inline-flex; gap: 2px; padding: 3px; border-radius: 10px; background: var(--lane); border: 1px solid var(--line); }
.segmented a, .segmented strong { padding: 4px 14px; border-radius: 8px; color: var(--muted); font-weight: 500; }
.segmented a:hover { color: var(--ink); text-decoration: none; }
.segmented strong { background: var(--panel); color: var(--ink); font-weight: 600; box-shadow: var(--shadow); }

/* ---- Tables ---- */
.scroll { overflow-x: auto; margin-bottom: 12px; border: 1px solid var(--card-line); border-radius: 16px; background: var(--panel); box-shadow: var(--shadow); }
table { width: 100%; border-collapse: collapse; background: var(--panel); }
th, td { text-align: left; padding: 9px 14px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: 12px; color: var(--muted); font-weight: 600; background: var(--sunken); }
tbody tr:hover td { background: var(--hover); }
tr:last-child td { border-bottom: 0; }
td.num, th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
td strong { overflow-wrap: normal; }
details.card table { margin-top: 10px; }

/* ---- Savings ---- */
.savings .big { font-size: 28px; font-weight: 700; color: var(--ok); line-height: 1.2; font-variant-numeric: tabular-nums; }
.savings .big.cost { color: var(--ink); }
.ledger { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px 24px; margin-bottom: 8px; }
.ledger > div { display: flex; flex-direction: column; gap: 2px; }
.savings code { font-size: 12px; }
.bars { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content; gap: 8px 12px; align-items: center; margin: 12px 0 8px; font-size: 13px; }
.track { background: var(--sunken); border-radius: 6px; height: 10px; overflow: hidden; }
.bar { height: 100%; border-radius: 6px; min-width: 2px; }
.bar.without { background: var(--bar-without); }
.bar.with { background: var(--bar-with); }

/* Phases (v1.0): one row per phase, the state as an icon tile and a pill, a short progress bar. */
.phase-list { list-style: none; margin: 0 0 18px; padding: 4px; }
.phase-list > li + li { border-top: 1px solid var(--line); }
.phase-row, .phase-list.compact > li { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 12px; color: inherit; text-decoration: none; }
a.phase-row:hover { background: color-mix(in srgb, var(--hue) 7%, transparent); }
.phase-key { flex: none; min-width: 3.2em; font-weight: 700; font-size: 13px; color: color-mix(in srgb, var(--hue, var(--muted)) var(--hue-ink-amt), var(--hue-ink-mix)); font-variant-numeric: tabular-nums; }
.phase-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.phase-name { font-weight: 600; line-height: 1.35; }
.phase-note { font-size: 13px; color: var(--muted); line-height: 1.4; }
.phase-side { flex: none; display: flex; align-items: center; gap: 10px; }
.phase-progress { display: inline-flex; align-items: center; gap: 8px; width: 120px; }
.phase-progress .track { flex: 1; height: 6px; }
.phase-list.compact { padding: 0; margin: 10px 0 0; }
.phase-list.compact .phase-row, .phase-list.compact > li { padding: 8px 4px; }
.phase-done > summary { list-style: none; cursor: pointer; }
.phase-done > summary::-webkit-details-marker { display: none; }
.phase-done > summary h2 { display: inline-flex; }
.phase-done > summary h2::after { content: '▸'; margin-left: 8px; color: var(--muted); }
.phase-done[open] > summary h2::after { content: '▾'; }
.phase-tasks { list-style: none; margin: 0; padding: 0; columns: 2 340px; column-gap: 24px; }
.phase-tasks li { break-inside: avoid; }
.phase-tasks a { display: flex; align-items: flex-start; gap: 8px; padding: 6px 0; color: inherit; text-decoration: none; line-height: 1.4; }
.phase-tasks a:hover span:last-child { text-decoration: underline; }
.phase-tasks .col-icon { flex: none; width: 20px; height: 20px; border-radius: 6px; }
.phase-tasks .ref { flex: none; }
.notes { overflow-wrap: anywhere; line-height: 1.55; }
.notes h4 { margin: 18px 0 6px; font-size: 14px; }
.notes h4:first-child { margin-top: 0; }
.notes p { margin: 0 0 8px; }
.notes ul, .notes ol { margin: 0 0 10px; padding-left: 22px; }
.notes li { margin: 3px 0; }
.notes code { font-size: 12.5px; padding: 1px 5px; border-radius: 5px; background: var(--sunken); }
/* Questions: open ones as a short list that waits for the person, answered ones folded by phase. */
.q-list { list-style: none; margin: 0; padding: 4px; }
.q-list > li + li { border-top: 1px solid var(--line); }
.q-open { display: flex; gap: 12px; align-items: flex-start; padding: 12px; }
.q-body { flex: 1; min-width: 0; }
.q-text { font-weight: 600; line-height: 1.45; }
.q-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; font-size: 13px; }
.q-groups { display: flex; flex-direction: column; gap: 10px; }
.q-group > summary { display: flex; align-items: center; gap: 10px; padding: 12px 16px; cursor: pointer; list-style: none; font-weight: 600; }
.q-group > summary::-webkit-details-marker { display: none; }
.q-group > summary::before { content: '▸'; color: var(--muted); font-size: 12px; }
.q-group[open] > summary::before { content: '▾'; }
.q-group-title { flex: 1; min-width: 0; }
.q-group > .q-list { border-top: 1px solid var(--line); padding: 2px 8px; }
.q-group-link { display: inline-block; margin: 4px 16px 12px; }
.qa > summary { display: flex; gap: 10px; align-items: baseline; padding: 9px 6px; cursor: pointer; list-style: none; line-height: 1.45; }
.qa > summary::-webkit-details-marker { display: none; }
.qa > summary:hover .qa-text { text-decoration: underline; }
.qa-text { flex: 1; min-width: 0; }
.qa .ref { flex: none; }
.qa-answer { margin: 0 6px 10px 46px; padding: 10px 14px; border-left: 3px solid var(--s-done); background: var(--sunken); border-radius: 0 10px 10px 0; }
.qa-answer .text { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; }
.qa-answer p { margin: 6px 0 0; }
.update-banner { position: fixed; right: 34px; bottom: 34px; z-index: 40; max-width: 440px; display: flex; gap: 10px; align-items: flex-start; padding: 12px 16px; border-radius: 14px; background: var(--panel); border: 1px solid color-mix(in srgb, var(--s-in_progress) 55%, transparent); box-shadow: var(--shadow-window, var(--shadow)); font-size: 13.5px; }
@media (max-width: 860px) { .update-banner { left: 12px; right: 12px; bottom: 12px; max-width: none; } }
.update-banner p { margin: 0; }
.update-banner .i { color: var(--s-in_progress); flex: none; margin-top: 2px; }
.untracked h3 { margin: 0 0 8px; font-size: 15px; }
.untracked ul { margin: 0 0 8px; display: grid; gap: 4px; }
.untracked .hint { margin: 0; }
p.untracked { margin: 10px 0 0; }
p.untracked a { color: var(--s-in_progress); font-weight: 600; }
.import-preview { margin: 0 14px 12px 58px; padding: 10px 14px; border-radius: 12px; background: var(--sunken); }
.import-preview > summary { cursor: pointer; font-weight: 600; font-size: 13px; }
.import-preview h4 { margin: 14px 0 4px; font-size: 13px; }
.import-preview .phase-list.compact > li { padding: 6px 0; }
@media (max-width: 860px) { .phase-progress { display: none; } .import-preview { margin-left: 14px; } }
${WIDTHS}

/* ---- Settings ---- */
ul.choices { list-style: none; margin: 0; padding: 0; }
ul.choices li { display: flex; align-items: center; gap: 10px; padding: 8px 0; }
ul.choices li + li { border-top: 1px solid var(--line); }
ul.choices li.on svg.i { color: var(--accent); }
.card > h3:first-child { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; }
.card > h3:first-child svg.i { color: var(--muted); }
.settings-grid { display: grid; gap: 0 24px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr)); align-items: start; }
dl.facts { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; margin: 0; font-size: 13px; }
dl.facts dt { color: var(--muted); }
dl.facts dd { margin: 0; overflow-wrap: anywhere; }
dl.facts code { font-size: 12px; }
.counts { display: flex; flex-wrap: wrap; gap: 4px 10px; }
.counts span, td.nowrap { white-space: nowrap; }
.svc { display: flex; align-items: flex-start; gap: 10px; }
.svc + .svc { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); }
.svc .dot { margin-top: 7px; }
.svc .dot.on { background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 22%, transparent); }

/* ---- Approvals in the browser (signed in from the terminal) ---- */
form.decide { margin: 0; }
.decide-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--sunken); }
.decide-bar .push { flex: 1; }
.decide-bar input.reason { flex: 1 1 14em; min-width: 0; font: inherit; height: 32px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--panel); color: var(--ink); }
form.decide button, a.button { font: inherit; font-weight: 600; font-size: 13px; height: 32px; padding: 0 14px; border-radius: 6px; border: 1px solid var(--line-strong); cursor: pointer; background: var(--panel); color: var(--ink); display: inline-flex; align-items: center; text-decoration: none; white-space: nowrap; }
form.decide button.yes { background: var(--ok); color: var(--panel); border-color: var(--ok); }
form.decide button.no { background: var(--bad-soft); color: var(--bad); border-color: var(--bad); }
form.decide button:hover, a.button:hover { filter: brightness(1.06); }
.item.pick { align-items: center; }
.item.pick > input[type=checkbox] { width: 16px; height: 16px; margin: 0; flex: none; accent-color: var(--accent); }
.pick-body { flex: 1; min-width: 0; display: flex; align-items: flex-start; gap: 12px; cursor: pointer; }
.pick-body .item-body { display: block; }
.row-actions { display: flex; gap: 6px; flex: none; }
form.decide .row-actions button { height: 28px; padding: 0 10px; font-size: 12.5px; }
.item-top .pill.mandatory { margin-left: 6px; }

/* ---- Getting started (overview, until every step is done) ---- */
.card.start { margin: 0 0 20px; padding: 14px 16px; background: var(--lane); border-color: color-mix(in srgb, var(--line) 60%, transparent); border-radius: 14px; box-shadow: none; }
.start-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.start-head h2 { margin: 0; }
.start-progress { color: var(--muted); font-size: 12.5px; margin-left: auto; }
.card.start > .meter { margin-bottom: 12px; }
ol.steps { list-style: none; margin: 0 0 8px; padding: 0; display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); }
ol.steps li { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--panel); box-shadow: var(--shadow); min-width: 0; }
ol.steps li.done { opacity: .75; }
.step-mark { display: grid; place-items: center; width: 22px; height: 22px; flex: none; border-radius: 50%; border: 2px solid var(--line-strong); margin-top: 1px; }
li.done .step-mark { background: var(--ok); border-color: var(--ok); color: var(--panel); }
.step-mark svg.i { width: 14px; height: 14px; }
.step-body { min-width: 0; }
.step-body p { margin: 6px 0 0; color: var(--ink-2); font-size: 13px; line-height: 1.5; }
.step-body pre { margin: 8px 0 0; white-space: pre-wrap; word-break: normal; overflow-wrap: anywhere; }

/* ---- Alert dialog (server-rendered, open; no scripts) ---- */
.scrim { position: fixed; inset: 0; z-index: 40; background: rgba(9, 15, 25, .55); }
dialog.alert { position: fixed; z-index: 41; inset: 0; margin: auto; height: fit-content; width: min(520px, calc(100vw - 32px)); max-height: calc(100vh - 48px); overflow: auto;
  padding: 22px 24px 20px; border: 1px solid var(--line); border-radius: 12px; background: var(--panel); color: var(--ink); box-shadow: 0 18px 48px rgba(0, 0, 0, .35); }
dialog.alert h2 { margin: 0 0 8px; font-size: 17px; font-weight: 650; }
dialog.alert p { margin: 0 0 10px; color: var(--muted); line-height: 1.5; }
dialog.alert.danger { border-top: 3px solid var(--bad); }
dialog.alert.warn { border-top: 3px solid var(--warn-line); }
dialog.alert ul.rules { margin: 4px 0 12px; padding: 10px 12px 10px 28px; background: var(--sunken); border-radius: 8px; }
dialog.alert ul.rules li { margin: 4px 0; }
dialog.alert .field-label { display: block; font-size: 12.5px; font-weight: 600; margin: 4px 0 6px; }
dialog.alert textarea { display: block; width: 100%; box-sizing: border-box; font: inherit; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--canvas); color: var(--ink); resize: vertical; }
dialog.alert textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.alert-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
dialog.alert button, dialog.alert a.button { font: inherit; font-weight: 600; font-size: 13px; height: 34px; padding: 0 16px; border-radius: 8px; border: 1px solid var(--line-strong); cursor: pointer; background: var(--panel); color: var(--ink); display: inline-flex; align-items: center; text-decoration: none; }
dialog.alert button.yes { background: var(--ok); border-color: var(--ok); color: var(--panel); }
dialog.alert button.no.solid { background: var(--bad); border-color: var(--bad); color: var(--panel); }
dialog.alert a.button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }

/* ---- Connect wizard (a dialog over the overview; every step is its own page) ---- */
dialog.alert.wizard { width: min(660px, calc(100vw - 32px)); padding: 18px 24px 20px; border-top: 3px solid var(--accent); }
.wizard-head { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.wizard-head h2 { display: flex; align-items: center; gap: 8px; margin: 0; flex: 1; font-size: 16px; }
.wizard-head h2 svg.i { color: var(--accent-text); vertical-align: 0; }
a.wizard-close { display: inline-flex; padding: 6px; border-radius: 6px; color: var(--muted); }
a.wizard-close:hover { background: var(--hover); color: var(--ink); }
ol.wsteps { list-style: none; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin: 0 0 18px; padding: 0; counter-reset: none; }
ol.wsteps li { display: flex; align-items: center; gap: 8px; padding-top: 8px; border-top: 3px solid var(--line); font-size: 12.5px; color: var(--muted); }
ol.wsteps li .n { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 50%; border: 1px solid var(--line-strong); font-size: 11.5px; font-weight: 600; flex: none; }
ol.wsteps li .n svg.i { width: 12px; height: 12px; vertical-align: 0; }
ol.wsteps li.done { border-top-color: var(--ok); color: var(--ink-2); }
ol.wsteps li.done .n { background: var(--ok); border-color: var(--ok); color: var(--panel); }
ol.wsteps li.current { border-top-color: var(--accent); color: var(--ink); font-weight: 600; }
ol.wsteps li.current .n { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
dialog.alert.wizard h3 { margin: 0 0 8px; font-size: 15px; font-weight: 650; }
dialog.alert.wizard h4 { margin: 14px 0 4px; font-size: 13px; font-weight: 650; }
dialog.alert.wizard pre { white-space: pre-wrap; word-break: normal; overflow-wrap: normal; overflow-x: auto; margin: 6px 0 12px; }
dialog.alert.wizard .hint { font-size: 12.5px; color: var(--muted); }
.choices { display: grid; gap: 8px; margin: 12px 0 4px; }
label.choice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; cursor: pointer; }
label.choice:hover { background: var(--hover); }
label.choice:has(input:checked) { border-color: var(--accent); background: var(--accent-soft); }
label.choice.sub { margin-left: 26px; }
label.choice input { margin: 2px 0 0; width: 16px; height: 16px; accent-color: var(--accent); flex: none; }
label.choice > span { display: grid; gap: 2px; }
label.choice strong { font-size: 13.5px; font-weight: 600; }
label.choice .hint { font-size: 12.5px; color: var(--muted); line-height: 1.4; }
ul.state { list-style: none; margin: 8px 0 12px; padding: 0; border: 1px solid var(--line); border-radius: 8px; }
ul.state li { display: flex; align-items: flex-start; gap: 10px; padding: 8px 12px; font-size: 13px; line-height: 1.45; }
ul.state li + li { border-top: 1px solid var(--line); }
ul.state li > span:nth-child(2) { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.state-mark { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 50%; border: 1.5px solid var(--warn-line); flex: none; margin-top: 1px; }
.state-mark svg.i { width: 12px; height: 12px; vertical-align: 0; }
ul.state li.ok .state-mark { background: var(--ok); border-color: var(--ok); color: var(--panel); }
.state-word { font-size: 12px; font-weight: 600; white-space: nowrap; color: var(--warn); }
ul.state li.ok .state-word { color: var(--ok); }
dialog.alert p.wizard-warn { padding: 8px 12px; border-radius: 8px; background: var(--warn-soft); color: var(--ink); border-left: 3px solid var(--warn-line); }
dialog.alert p.wizard-wait { padding: 8px 12px; border-radius: 8px; background: var(--info-soft); color: var(--ink); }
dialog.alert p.wizard-ok { display: flex; gap: 8px; padding: 10px 12px; border-radius: 8px; background: var(--ok-soft); color: var(--ink); }
dialog.alert p.wizard-ok svg.i { color: var(--ok); margin-top: 2px; }
.alert-actions .grow { flex: 1; }
.alert-actions a.button, .alert-actions button { gap: 6px; }
dialog.alert button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
.card-action { margin: 10px 0 0; }
.card-action a.button.primary, .step-body a.button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); gap: 6px; }
.card-foot { margin: 0; padding: 10px 14px; border-top: 1px solid var(--line); font-size: 13px; }
.card-foot a { display: inline-flex; align-items: center; gap: 6px; }

/* ---- Widths ---- */
@media (min-width: 1500px) {
  .page { padding: 26px 40px 44px; }
  .topbar { padding: 10px 40px; }
}
@media (max-width: 860px) {
  .app { grid-template-columns: minmax(0, 1fr); }
  nav.rail { position: static; height: auto; flex-direction: row; padding: 10px 12px; gap: 10px; overflow-x: auto; }
  .rail .logo { width: 38px; height: 38px; border-radius: 12px; flex: none; }
  .rail-list { display: flex; margin: 0; padding: 0 0 0 10px; border-top: 0; border-left: 1px solid var(--rail-line); width: auto; }
  .rail-list a::before { display: none; }
  .av.rail { width: 38px; height: 38px; font-size: 15px; }
  .rail-foot { margin: 0 0 0 auto; padding: 0 0 0 10px; border-top: 0; border-left: 1px solid var(--rail-line); width: auto; display: flex; align-items: center; }
  .frame { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto; }
  .content, .frame > .note { grid-column: 1; }
  .pnav { grid-row: auto; position: static; width: auto; height: auto; padding: 10px 12px 0; border-right: 0; border-bottom: 1px solid var(--line); }
  .pnav-head { padding: 2px 4px 8px; }
  .pnav-label { display: none; }
  .pnav { display: block; }
  .pnav-spot { display: none; }
  .pnav-list { display: flex; gap: 2px; overflow-x: auto; padding-bottom: 8px; }
  .pnav-list ul { display: flex; gap: 2px; }
  .pnav li a { height: 34px; white-space: nowrap; }
  .topbar { position: static; padding: 8px 16px; }
  .page { padding: 18px 16px 32px; }
  .frame > .note { padding: 12px 16px 20px; }
}
@media (max-width: 560px) {
  .item.pick { flex-wrap: wrap; }
  .row-actions { width: 100%; justify-content: flex-end; }
  .crumbs { flex-basis: 100%; }
  form.search, form.search .field { flex: 1; }
  form.search input { width: 100%; }
  .msg { gap: 6px; }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`;
