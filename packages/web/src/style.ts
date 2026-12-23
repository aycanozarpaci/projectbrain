import { BRAIN_STYLE } from './brain.js';

/*
 * The CSP forbids inline styles, so sizes that depend on data come from classes: w0..w100 in steps
 * of five for bars, h0..h100 for chart columns, d1..d25 for the turns of an animation.
 */
const SIZES = [
  ...Array.from({ length: 21 }, (_, i) => `.w${i * 5} { width: ${i * 5}%; }`),
  ...Array.from({ length: 101 }, (_, i) => `.h${i} { height: ${i}%; }`),
  ...Array.from({ length: 25 }, (_, i) => `.d${i + 1} { --d: ${((i + 1) * 0.16).toFixed(2)}s; }`),
].join('\n');

/*
 * The design language is described in DESIGN.md at the repository root. In short:
 *   - A dark console stands on a light (or black) stage. What is dark is the frame and the opening
 *     of a page; the work itself lies on bright cards.
 *   - Every kind of record has one colour, the colour of its lobe in the brain.
 *   - Yellow, --signal, means one thing: this waits for you.
 */
const LIGHT = `
  --canvas: #e9f0ed; --stage: radial-gradient(70vw 60vh at 100% 0%, #cdf0e2 0%, transparent 70%), radial-gradient(60vw 60vh at 20% 110%, #ddd5fb 0%, transparent 65%); --panel: #ffffff; --lane: #dfe9e5; --sunken: #edf2f0; --hover: #f4f8f6;
  --night: linear-gradient(150deg, #1a5143 0%, #103128 42%, #091c17 100%) #103128; --night-edge: rgba(255, 255, 255, .1); --console: linear-gradient(180deg, #123a30 0%, #0b241d 55%, #071914 100%) #0b241d; --plate: linear-gradient(180deg, #1e5445 0%, #143d32 38%, #0f3027 100%) #143d32;
  --ink: #15201c; --ink-2: #37443f; --muted: #4d5b56; --faint: #54625d; --line: #dfe7e4; --line-strong: #b4c1bc;
  --signal: #fbc02d; --on-signal: #2b1e00; --signal-soft: #fef3d0; --signal-text: #7a5000; --signal-line: #ecc763;
  --ok: #1f6f47; --ok-soft: #dff2e7; --bad: #ac2f28; --bad-soft: #fbe3e0; --info: #2b63a8; --info-soft: #dfeafb;
  --shadow-over: 0 24px 60px -16px rgba(12, 38, 30, .45); --shadow-card: 0 1px 0 rgba(255, 255, 255, .9) inset, 0 1px 2px rgba(12, 38, 30, .07), 0 14px 32px -20px rgba(12, 38, 30, .35); --shadow-night: 0 1px 0 rgba(255, 255, 255, .16) inset, 0 30px 60px -30px rgba(5, 30, 22, .8);
  --s-backlog: #64736e; --s-ready: #2b63a8; --s-in_progress: #7443b0; --s-in_review: #8f5e00; --s-done: #1f6f47; --s-blocked: #ac2f28;
  --l-backlog: #dce5e2; --l-ready: #d3e3fa; --l-in_progress: #e6daf8; --l-in_review: #fdebb4; --l-done: #cbecd8; --l-blocked: #f9d3cf; --lane-edge: 0%;
  --c1: #138a70; --c2: #4a7fd4; --c3: #b0579c; --c4: #8a6d1f; --c5: #5f7d2a; --c6: #7a5bc4; --c7: #7d8b86; --c8: #b3563a;
`;
const DARK = `
  --canvas: #080c0b; --stage: radial-gradient(70vw 60vh at 100% 0%, #0f3329 0%, transparent 70%), radial-gradient(60vw 60vh at 20% 110%, #211943 0%, transparent 65%); --panel: #161c1a; --lane: #131917; --sunken: #232a28; --hover: #1d2422;
  --night: linear-gradient(150deg, #17473b 0%, #0e2b24 42%, #08140f 100%) #0e2b24; --night-edge: rgba(255, 255, 255, .12); --console: linear-gradient(180deg, #0f2f27 0%, #0a1c17 55%, #060f0c 100%) #0a1c17; --plate: linear-gradient(180deg, #1a4a3d 0%, #113229 38%, #0c241d 100%) #113229;
  --ink: #eef2f0; --ink-2: #c5ceca; --muted: #9aa6a1; --faint: #929e99; --line: #2a302d; --line-strong: #4b5551;
  --signal: #fbc02d; --on-signal: #241900; --signal-soft: #332a10; --signal-text: #fbd05f; --signal-line: #75601f;
  --ok: #72cf9a; --ok-soft: #173024; --bad: #f4958c; --bad-soft: #42211f; --info: #8fbdf5; --info-soft: #1a2c44;
  --shadow-over: 0 24px 60px -12px rgba(0, 0, 0, .85); --shadow-card: 0 1px 0 rgba(255, 255, 255, .06) inset, 0 16px 34px -22px #000; --shadow-night: 0 1px 0 rgba(255, 255, 255, .14) inset, 0 30px 60px -30px #000;
  --s-backlog: #9aa6a1; --s-ready: #8fbdf5; --s-in_progress: #c5a3f2; --s-in_review: #fbd05f; --s-done: #72cf9a; --s-blocked: #f4958c;
  --l-backlog: #1b201e; --l-ready: #14243a; --l-in_progress: #281c3b; --l-in_review: #33290f; --l-done: #123024; --l-blocked: #401c1a; --lane-edge: 28%;
  --c1: #2ba888; --c2: #5f8fe0; --c3: #c26bb0; --c4: #b0913f; --c5: #8aa94a; --c6: #a58bea; --c7: #7f8c87; --c8: #d07a5c;
`;

/** The same in both themes: the lobes' colours on dark ground, and the filled tiles with their ink. */
const FIXED = `
  --h-decisions: #7cc4ff; --h-rules: #ff917c; --h-memory: #bba6ff; --h-tasks: #5fe3ab; --h-notes: #ff9fd8; --h-waiting: #fbc02d;
  --on-night: #f1fbf6; --on-night-2: #b9d3c8; --block-ink: #10201b;
`;

/** The bundled typeface (fonts.ts), served by the dashboard itself. */
const FACES = [400, 500, 600, 700]
  .map((w) => `@font-face { font-family: "Be Vietnam Pro"; font-style: normal; font-weight: ${w}; font-display: swap; src: url("/fonts/${w}.woff2") format("woff2"); }`)
  .join('\n');

/** The dashboard's only stylesheet, served as /style.css (the CSP forbids inline styles). */
export const STYLE = `
${FACES}
:root { ${FIXED} ${LIGHT} color-scheme: light dark; }
/* The theme follows the system unless the settings force one (data-theme on <html>). */
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${DARK} } }
:root[data-theme="dark"] { ${DARK} color-scheme: dark; }
:root[data-theme="light"] { color-scheme: light; }

/* ---- Base. Spacing steps: 2 4 6 8 12 16 20 24 32 48. Radius: 6 tags, 10 controls, 14 task cards, 20 cards and lanes, 26 the console and page openings. ---- */
* { box-sizing: border-box; }
html, body { margin: 0; overflow-x: clip; }
body { min-height: 100vh; color: var(--ink); background: var(--stage) fixed, var(--canvas); font: 14px/1.55 "Be Vietnam Pro", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif; -webkit-font-smoothing: antialiased; accent-color: var(--ink); }
::selection { background: var(--signal); color: var(--on-signal); }
a { color: var(--ink); text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
a:hover { text-decoration-color: currentColor; }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; border-radius: 4px; }
code, pre { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 12.5px; font-variant-ligatures: none; }
code { background: var(--sunken); padding: 2px 6px; border-radius: 4px; overflow-wrap: anywhere; }
pre { background: var(--sunken); padding: 10px 12px; border-radius: 6px; overflow-x: auto; white-space: pre-wrap; word-break: break-word; margin: 8px 0; }
svg.i { width: 16px; height: 16px; flex: none; vertical-align: -3px; }
h1 { font-size: 34px; line-height: 1.12; font-weight: 700; margin: 0; letter-spacing: -.04em; overflow-wrap: anywhere; text-wrap: balance; }
h2 { display: flex; align-items: center; gap: 8px; font-size: 20px; line-height: 1.3; font-weight: 700; letter-spacing: -.025em; margin: 36px 0 14px; }
h3 { font-size: 14px; font-weight: 600; margin: 16px 0 6px; }
p { margin: 0 0 10px; }
.muted { color: var(--muted); }
.small { font-size: 13px; }
.grow { flex: 1; min-width: 0; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
/* A record's number: the text face with even figures, so A-5 and A-12 line up. */
.ref { font-size: 13px; font-weight: 500; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.empty { color: var(--muted); margin: 0; padding: 20px; border-radius: 20px; background: var(--lane); }
.hint { color: var(--muted); font-size: 13px; margin: 0; }
.card + .hint { margin-top: 12px; }
mark { background: var(--signal-soft); color: inherit; border-radius: 2px; padding: 0 2px; }
:target { outline: 2px solid var(--ink); outline-offset: 2px; }
ul.plain { margin: 4px 0; padding-left: 20px; }
details summary { cursor: pointer; }

/* ---- Frame: a dark console with the projects and, raised on it, the project's menu ---- */
.app { --gap: 12px; display: grid; grid-template-columns: 76px minmax(0, 1fr); min-height: 100vh; }
.frame { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-rows: 1fr auto; min-width: 0; }
.content, .frame > .note { grid-column: 2; min-width: 0; }

nav.rail { position: sticky; top: var(--gap); z-index: 6; height: calc(100vh - 2 * var(--gap)); margin: var(--gap) 0 var(--gap) var(--gap); display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 14px 0; border-radius: 26px; background: var(--console); box-shadow: var(--shadow-night); overflow-y: auto; scrollbar-width: none; }
/* On a project page the rail and the menu are one body: the rail's ground runs on under the menu. */
.app:has(.pnav) nav.rail { border-radius: 26px 0 0 26px; box-shadow: 0 1px 0 rgba(255, 255, 255, .16) inset; }
.rail a { text-decoration: none; }
.rail .logo { display: grid; place-items: center; flex: none; width: 44px; height: 44px; border-radius: 14px; color: #0b241d; background: linear-gradient(160deg, #c9ffe6, #5fe3ab 60%, #2fb98a); box-shadow: 0 1px 0 rgba(255, 255, 255, .7) inset, 0 10px 24px -8px rgba(95, 227, 171, .65); }
.rail .logo svg.i { width: 26px; height: 26px; vertical-align: 0; }
.rail .logo:hover { filter: brightness(1.08); }
.rail-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 14px; justify-items: center; }
.rail-list a { position: relative; display: block; border-radius: 14px; }
.rail-list a .av { filter: saturate(1.5) brightness(1.12); box-shadow: 0 1px 0 rgba(255, 255, 255, .3) inset, 0 8px 16px -8px #000; transition: opacity .15s, transform .15s; }
.rail-list a .av.pic { filter: none; }
.rail-list a:hover .av { transform: translateY(-1px); }
.rail-list a.current .av { box-shadow: 0 1px 0 rgba(255, 255, 255, .35) inset, 0 0 0 2px #0f3027, 0 0 0 4px var(--on-night); }
.rail-list a.missing .av { opacity: .35; }
.av.rail { width: 42px; height: 42px; font-size: 17px; font-weight: 700; border-radius: 14px; }
.rail-list .badge { position: absolute; right: -8px; top: -7px; box-shadow: 0 0 0 2px #0d2b23; }
.rail-foot { margin-top: auto; display: grid; gap: 6px; justify-items: center; }
.rail-foot a { display: grid; place-items: center; width: 42px; height: 42px; border-radius: 14px; color: var(--on-night-2); }
.rail-foot a svg.i { width: 19px; height: 19px; vertical-align: 0; }
.rail-foot a:hover { background: rgba(255, 255, 255, .1); color: var(--on-night); }
nav.rail :focus-visible, .pnav :focus-visible, .hero :focus-visible, .mast :focus-visible { outline-color: var(--on-night); }
/* One theme button: it shows the theme it switches to. Following the system, CSS picks the link. */
.rail-foot a.theme-toggle.sys-dark { display: none; }
@media (prefers-color-scheme: dark) { .rail-foot a.theme-toggle.sys-light { display: none; } .rail-foot a.theme-toggle.sys-dark { display: grid; } }

/* A page's part of the brain: --hue on dark ground, for its menu row, its header and its records. */
.k-decisions { --hue: var(--h-decisions); } .k-rules { --hue: var(--h-rules); } .k-memory { --hue: var(--h-memory); } .k-tasks { --hue: var(--h-tasks); } .k-notes { --hue: var(--h-notes); } .k-waiting { --hue: var(--h-waiting); } .k-all { --hue: #d5f5e7; }

/* Avatars: colour from the project or agent id (av0..av7), all at one lightness. */
.av { display: inline-grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: 50%; color: #fff; font-weight: 600; font-size: 13px; line-height: 1; }
.av.sm { width: 24px; height: 24px; font-size: 12px; }
.av.xs { width: 20px; height: 20px; font-size: 11px; }
.av.md { width: 32px; height: 32px; font-size: 14px; border-radius: 6px; }
.av.lg { width: 40px; height: 40px; font-size: 17px; border-radius: 8px; }
.av0 { background: oklch(.52 .08 20); } .av1 { background: oklch(.52 .08 55); } .av2 { background: oklch(.5 .08 145); } .av3 { background: oklch(.52 .08 235); }
.av4 { background: oklch(.5 .07 190); } .av5 { background: oklch(.52 .08 262); } .av6 { background: oklch(.52 .08 300); } .av7 { background: oklch(.52 .08 345); }
.c0, .c1, .c2, .c3, .c4, .c5, .c6, .c7 { color: var(--ink); }
.badge { display: inline-block; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--signal); color: var(--on-signal); font-size: 12px; font-weight: 600; line-height: 18px; text-align: center; font-variant-numeric: tabular-nums; }
/* Agents with a known brand show its mark (brands.ts) in a tile of the brand colour. */
.av.pic { overflow: hidden; background: none; }
.av.pic img { display: block; width: 100%; height: 100%; object-fit: cover; }
.av.brand { background: var(--b, #20242c); }
.av.brand svg { width: 58%; height: 58%; }
.brand-claude { --b: #d97757; } .brand-codex { --b: #0d0f14; } .brand-cursor { --b: #000000; } .brand-gemini { --b: linear-gradient(135deg, #4c8df6, #9b72f2); }
.brand-copilot { --b: #000000; } .brand-windsurf { --b: #0b100f; } .brand-cline { --b: #18181b; } .brand-deepseek { --b: #5786fe; }
.brand-mistral { --b: #fa520f; } .brand-ollama { --b: #000000; } .brand-perplexity { --b: #1fb8cd; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .av.brand { box-shadow: 0 0 0 1px var(--line-strong); } }
:root[data-theme="dark"] .av.brand { box-shadow: 0 0 0 1px var(--line-strong); }
/* Working now: tied to the journal, so a still dot is enough. */
.pulse { display: inline-block; width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--s-in_progress); }
.person-now { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 13px; text-decoration: none; }
.person-now:hover .now-title { text-decoration: underline; text-underline-offset: 3px; }
.person-now .now-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.crew { display: flex; align-items: center; gap: 4px; }

/* Project menu: a raised plate on the console. */
.pnav { grid-row: 1 / span 2; position: sticky; top: var(--gap); z-index: 5; width: 264px; height: calc(100vh - 2 * var(--gap)); margin: var(--gap) 0; border-radius: 0 26px 26px 0; padding: 8px 8px 8px 0; background: var(--console); box-shadow: 0 1px 0 rgba(255, 255, 255, .16) inset, 26px 30px 50px -36px rgba(5, 30, 22, .8); color: var(--on-night); }
.pnav-plate { display: flex; flex-direction: column; height: 100%; padding: 14px 10px 10px; border-radius: 20px; overflow-y: auto; scrollbar-width: none; background: radial-gradient(220px 160px at 78% -4%, rgba(125, 255, 206, .3), transparent 70%), var(--plate); box-shadow: 0 1px 0 rgba(255, 255, 255, .22) inset, 0 0 0 1px rgba(255, 255, 255, .06) inset, -10px 0 26px -12px rgba(0, 0, 0, .7), 0 18px 30px -20px #000; }
.pnav a { text-decoration: none; }
.pnav-head { display: flex; align-items: center; gap: 10px; padding: 2px 10px 14px; margin: 0; border-radius: 10px; color: var(--on-night); }
.pnav-head .av { display: none; }
.pnav-top { display: flex; align-items: flex-start; }
.pnav-top .pnav-head { flex: 1; min-width: 0; }
.pnav-edit { display: inline-flex; padding: 7px; border-radius: 8px; color: var(--on-night-2); }
.pnav-edit:hover { background: rgba(255, 255, 255, .1); color: var(--on-night); }
.pnav-edit svg.i { width: 15px; height: 15px; }
.pnav-name { display: grid; min-width: 0; }
.pnav-name strong { font-size: 21px; font-weight: 700; letter-spacing: -.035em; line-height: 1.25; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pnav-name span { color: var(--on-night-2); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pnav-label { margin: 18px 10px 6px; color: var(--on-night-2); font-size: 12px; font-weight: 500; }
.pnav ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.pnav li a { position: relative; display: flex; align-items: center; gap: 10px; height: 40px; padding: 0 10px 0 6px; border-radius: 13px; color: #d9ebe3; font-weight: 500; }
.nav-icon { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: 9px; color: var(--hue); transition: background-color .15s; }
.nav-icon svg.i { width: 17px; height: 17px; vertical-align: 0; }
.pnav li a:hover { background: rgba(255, 255, 255, .07); color: #fff; }
/* Where you are: a lit key that rises from the plate, in the page's own colour. */
.pnav li a.current { color: #fff; font-weight: 600; background: linear-gradient(180deg, rgba(255, 255, 255, .2), rgba(255, 255, 255, .08)); box-shadow: 0 1px 0 rgba(255, 255, 255, .32) inset, 0 -1px 0 rgba(0, 0, 0, .3) inset, 0 12px 22px -10px rgba(0, 0, 0, .75); view-transition-name: nav-here; }
.pnav li a.current .nav-icon { background: var(--hue); color: #0c2019; box-shadow: 0 1px 0 rgba(255, 255, 255, .55) inset, 0 6px 16px -4px var(--hue); }
.pnav .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pnav .count { min-width: 22px; color: var(--on-night-2); font-size: 12px; font-weight: 500; line-height: 22px; text-align: center; font-variant-numeric: tabular-nums; }
.pnav a.current .count:not(.attn) { color: var(--on-night); }
.pnav .count.attn { padding: 0 7px; border-radius: 11px; background: var(--signal); color: var(--on-signal); font-weight: 700; box-shadow: 0 1px 0 rgba(255, 255, 255, .5) inset, 0 6px 14px -6px var(--signal); }
.pnav-spot { display: grid; margin-top: auto; padding: 14px; border-radius: 16px; background: rgba(3, 18, 13, .45); box-shadow: 0 1px 0 rgba(0, 0, 0, .5) inset, 0 1px 0 rgba(255, 255, 255, .08); color: var(--on-night-2); font-size: 12px; line-height: 1.45; }
.pnav-list { margin-bottom: 14px; }
.pnav-spot strong { color: #fff; font-size: 22px; font-weight: 700; letter-spacing: -.035em; font-variant-numeric: tabular-nums; }
.pnav-spot .spark { height: 30px; margin: 6px 0 8px; fill: var(--h-memory); }
.pnav-spot:hover { background: rgba(3, 18, 13, .7); }
.spark { display: block; width: 100%; }
.spark .none { opacity: .35; }

/* Main column. */
.topbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; min-height: 60px; padding: 12px 24px 8px; }
.crumbs { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; white-space: nowrap; overflow: hidden; }
.crumbs a { color: var(--muted); text-decoration: none; }
.crumbs a:hover { color: var(--ink); }
.crumbs span[aria-current] { color: var(--ink); overflow: hidden; text-overflow: ellipsis; }
.crumbs svg.sep { width: 14px; height: 14px; opacity: .6; vertical-align: 0; }
form.search { display: flex; align-items: center; }
form.search .field, .filters .field { position: relative; display: flex; align-items: center; }
form.search .field svg.i, .filters .field svg.i { position: absolute; left: 10px; color: var(--muted); pointer-events: none; }
form.search input { width: 19em; max-width: 100%; }
/* Every single-line control has one height, one radius and one border. */
form.search input, .filters input[type=search], .filters input[type=date], .filters select, .more-filters > summary, .decide-bar input.reason, a.live { font: inherit; font-size: 13px; height: 38px; border: 1px solid transparent; border-radius: 12px; background: var(--panel); color: var(--ink); box-shadow: var(--shadow-card); }
form.search input, .filters input[type=search] { padding: 0 10px 0 34px; }
input::placeholder { color: var(--faint); opacity: 1; }
form.search input:focus, .filters input:focus, .filters select:focus { outline: 2px solid var(--ink); outline-offset: -1px; }
a.live { display: inline-flex; align-items: center; gap: 7px; padding: 0 12px; color: var(--ink-2); text-decoration: none; white-space: nowrap; }
a.live:hover { border-color: var(--muted); color: var(--ink); }
a.live svg.i { width: 15px; height: 15px; vertical-align: 0; }
a.live .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); }
a.live.held .dot, html[data-live=lost] a.live .dot { background: var(--muted); }
/* The live script keeps the page in place itself; both at once would move it twice. */
html[data-live], html[data-live] * { overflow-anchor: none; }
.live-sky { position: fixed; inset: 0; z-index: 40; width: 100%; height: 100%; pointer-events: none; }
/* A very wide window is used, up to where lines and tables would get hard to follow. */
.page, .topbar { width: 100%; max-width: 2240px; margin-inline: auto; }
.page { padding: 4px 24px 48px; }
.page-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 12px 0 24px; }
.page-head .sub { margin: 6px 0 0; max-width: 84ch; color: var(--muted); font-size: 14px; }
.page-head + h2 { margin-top: 0; }

/* A page's opening: a dark plate with its lobe shining in the brain. */
.mast, .hero { position: relative; overflow: clip; border-radius: 26px; color: var(--on-night); background: radial-gradient(46% 130% at 88% 40%, color-mix(in srgb, var(--hue, #5fe3ab) 26%, transparent), transparent 70%), var(--night); box-shadow: var(--shadow-night); }
.mast { display: flex; align-items: center; gap: 20px; min-height: 172px; padding: 26px 300px 26px 36px; margin-bottom: 24px; view-transition-name: opening; }
.mast h1 { font-size: 46px; }
.mast .sub { margin: 10px 0 0; max-width: 64ch; color: #cfe4da; font-size: 15px; }
.mast .sub a, .mast .ref { color: inherit; }
.mast .crew { flex: none; }
.mast .crew .av { width: 32px; height: 32px; box-shadow: 0 0 0 3px #14392f; }
.mast .crew .av + .av { margin-left: -10px; }
.mast-brain { position: absolute; right: 24px; top: 50%; width: 256px; transform: translateY(-50%); }
.crew .av.more { background: #2c5a4c; color: #fff; }
.frame > .note { margin: 0; padding: 0 24px 24px; max-width: 90ch; color: var(--faint); font-size: 13px; }

/* ---- Buttons: one filled button per decision, the rest outlined ---- */
form.decide button, a.button, dialog.alert button, dialog.alert a.button, .filter-panel button { font: inherit; font-size: 13px; font-weight: 600; height: 38px; padding: 0 16px; border-radius: 12px; border: 1px solid var(--line-strong); cursor: pointer; background: var(--panel); color: var(--ink); display: inline-flex; align-items: center; gap: 6px; text-decoration: none; white-space: nowrap; transition: background-color .12s ease-out, border-color .12s ease-out; }
form.decide button:hover, a.button:hover, dialog.alert button:hover, .filter-panel button:hover { background: var(--hover); border-color: var(--muted); }
form.decide button:active, a.button:active, dialog.alert button:active, .filter-panel button:active { transform: translateY(1px); }
form.decide .row-actions button.yes, .filter-panel button, a.button.primary, dialog.alert button.yes, dialog.alert button.primary, dialog.alert a.button.primary { background: var(--ink); border-color: var(--ink); color: var(--canvas); }
form.decide .row-actions button.yes:hover, .filter-panel button:hover, a.button.primary:hover, dialog.alert button.yes:hover, dialog.alert button.primary:hover, dialog.alert a.button.primary:hover { background: var(--ink-2); border-color: var(--ink-2); }
dialog.alert button.no.solid { background: var(--bad); border-color: var(--bad); color: var(--canvas); }

/* ---- Building blocks ---- */
.card { background: var(--panel); border: 1px solid transparent; border-radius: 20px; box-shadow: var(--shadow-card); padding: 20px; margin-bottom: 14px; }
.card > :first-child { margin-top: 0; }
.card > :last-child { margin-bottom: 0; }
.card.flush { padding: 0; overflow: clip; }
.card.flush > .hint { padding: 14px 20px; border-top: 1px solid var(--line); }
.card.attn { border-color: var(--signal-line); background: var(--signal-soft); }
.card.prose p, .card .text { max-width: 72ch; }
.card .text { white-space: pre-wrap; overflow-wrap: anywhere; }
.flash { border-color: var(--ok); background: var(--ok-soft); }
.flash.bad { border-color: var(--bad); background: var(--bad-soft); }
.stack { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); align-items: start; }
.stack > .card { margin: 0; }

/* Lists of items (requests, tasks, search hits). */
ul.list { list-style: none; margin: 0; padding: 0; }
ul.list > li + li { border-top: 1px solid var(--line); }
.item { display: flex; align-items: flex-start; gap: 14px; padding: 14px 20px; color: var(--ink); text-decoration: none; }
.item.link:hover { background: var(--hover); }
.item > .dot { margin-top: 7px; }
.item-body { flex: 1; min-width: 0; }
.item-top { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.item-title { font-weight: 500; overflow-wrap: anywhere; }
.item-sub { color: var(--muted); font-size: 13px; margin-top: 2px; }
.item .hint { margin-top: 6px; }
.kind { color: var(--muted); font-size: 13px; white-space: nowrap; }
.glyph { display: grid; place-items: center; width: 24px; height: 24px; flex: none; color: var(--muted); }
.glyph svg.i { width: 20px; height: 20px; vertical-align: 0; }
.glyph.attn { color: var(--ink-2); }

/* Status words. Only what a person has to notice gets a tint. */
.pill { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500; color: var(--ink-2); white-space: nowrap; }
.pill::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--hue, var(--muted)); }
.pill.active, .pill.approved, .pill.answered, .pill.ok { --hue: var(--ok); }
.pill.rejected, .pill.error, .pill.stale { --hue: var(--bad); }
.pill.superseded, .pill.note { --hue: var(--s-backlog); }
.pill.proposed, .pill.pending, .pill.open, .pill.warn { --hue: var(--signal); }
.pill.error, .pill.stale { color: var(--bad); }
.pill.mandatory { padding: 0 8px; border-radius: 6px; background: var(--bad-soft); color: var(--bad); line-height: 22px; }
.pill.mandatory::before { content: none; }
.backlog { --hue: var(--s-backlog); --tint: var(--l-backlog); } .ready { --hue: var(--s-ready); --tint: var(--l-ready); } .in_progress { --hue: var(--s-in_progress); --tint: var(--l-in_progress); }
.in_review { --hue: var(--s-in_review); --tint: var(--l-in_review); } .done { --hue: var(--s-done); --tint: var(--l-done); } .blocked { --hue: var(--s-blocked); --tint: var(--l-blocked); }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--hue, var(--muted)); flex: none; }

/* ---- What waits for you: the one place that uses the signal colour at full strength ---- */
.turn { display: inline-block; flex: none; padding: 0 8px; border-radius: 6px; background: var(--signal); color: var(--on-signal); font-size: 13px; font-weight: 600; line-height: 22px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.attention { margin: 0 0 36px; }
.attention .asks { margin: 14px 0 0; }
.card.waiting { margin: 0; }
.card.waiting > ul.list > li, .card.waiting form > ul.list > li { padding: 4px 0 8px; }
.card.waiting .item { padding: 14px 20px 6px; }
.card.waiting .item-top { flex-wrap: nowrap; }
.card.waiting .item-title { min-width: 0; font-size: 15px; font-weight: 600; line-height: 1.45; }
.card.waiting li:has(input[name="ref"]:checked) { background: var(--signal-soft); }
form.decide { margin: 0; }
.decide-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 14px 20px; border-bottom: 1px solid var(--line); }
.decide-bar .push { flex: 1 1 0; }
.decide-bar input.reason { border-color: var(--line-strong); flex: 1 1 10em; max-width: 26em; min-width: 0; padding: 0 10px; }
.item.pick { align-items: flex-start; }
.item.pick > input[type=checkbox] { width: 16px; height: 16px; margin: 4px 0 0; flex: none; accent-color: var(--ink); }
.pick-body { flex: 1; min-width: 0; display: flex; align-items: flex-start; gap: 12px; cursor: pointer; }
.pick-body .item-body { display: block; }
.row-actions { display: flex; gap: 8px; flex: none; }

/* The words being approved: labels in one column, text in the next, at a readable width. */
.import-preview { margin: 0 20px 8px 58px; }
.card.waiting li:has(.pick) .import-preview { margin-left: 88px; }
.import-preview > summary { width: fit-content; color: var(--muted); font-size: 13px; }
.import-preview > summary:hover { color: var(--ink); }
.import-preview .full-text { margin: 6px 0 0; max-width: 84ch; white-space: pre-wrap; overflow-wrap: anywhere; }
.import-preview .full-text > strong { font-weight: 500; color: var(--muted); }
.import-preview > .field { display: grid; grid-template-columns: 7.5rem minmax(0, 1fr); gap: 0 12px; }
.import-preview > .field.mark { grid-template-columns: 1rem minmax(0, 1fr); gap: 0 8px; }
.import-preview > .field.mark > strong { color: var(--ink); }
.import-preview > .full-text.muted, .import-preview > .evidence-details { margin-top: 2px; padding-left: 28px; font-size: 13px; }
.import-preview > .evidence-details { color: var(--ink-2); }
.import-preview .said { display: block; margin: 0; padding-left: 10px; border-left: 1px solid var(--line-strong); }
.import-preview > p { margin: 8px 0 0; font-size: 13px; }
.import-preview h4 { margin: 16px 0 4px; font-size: 14px; }
.import-preview .phase-list.compact > li { flex-wrap: wrap; padding: 6px 0; }
.import-preview .phase-full { flex-basis: 100%; }

/* One switch folds or opens all texts under the requests. */
.switch { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; color: var(--ink-2); font-size: 13px; text-decoration: none; }
.switch:hover { color: var(--ink); }
.knob { position: relative; width: 34px; height: 20px; flex: none; border-radius: 10px; background: var(--line-strong); transition: background-color .15s ease-out; }
.knob::after { content: ""; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--panel); transition: transform .15s ease-out; }
.switch[aria-checked="true"] .knob { background: var(--ink); }
.switch[aria-checked="true"] .knob::after { transform: translateX(14px); }
.more-waiting { display: flex; flex-wrap: wrap; gap: 6px 20px; margin: 12px 0 0; font-size: 13px; }

/* ---- Overview: the opening, then four tiles ---- */
.hero { display: grid; grid-template-columns: minmax(0, 1fr) auto; min-height: 452px; margin-bottom: 16px; view-transition-name: opening; }
.hero::before { content: ""; position: absolute; inset: 0; background-image: radial-gradient(rgba(190, 255, 226, .2) 1px, transparent 1.2px); background-size: 22px 22px; mask-image: radial-gradient(60% 90% at 84% 46%, #000, transparent 78%); }
.hero-words { position: relative; z-index: 1; display: flex; flex-direction: column; align-items: flex-start; padding: 40px 0 32px 44px; }
.hero-when { display: flex; align-items: center; gap: 12px; margin: 0 0 16px; color: #cfe4da; font-size: 15px; }
.faces { display: flex; }
.faces .av { width: 30px; height: 30px; box-shadow: 0 0 0 3px #164436; }
.faces .av + .av { margin-left: -9px; }
.hero-text { margin: 0; max-width: 19ch; font-size: clamp(34px, 3.7vw, 64px); font-weight: 700; line-height: 1.06; letter-spacing: -.05em; text-wrap: balance; }
.hero-more { margin: 16px 0 0; max-width: 54ch; color: #cfe4da; font-size: 16px; line-height: 1.55; text-wrap: pretty; }
.hero-do { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 22px; margin: 26px 0 34px; }
.hero-do a { font-weight: 600; font-size: 15px; }
.go { display: inline-flex; align-items: center; gap: 10px; height: 50px; padding: 0 22px; border-radius: 16px; background: linear-gradient(180deg, #ffd96b, var(--signal)); color: var(--on-signal); text-decoration: none; box-shadow: 0 1px 0 rgba(255, 255, 255, .75) inset, 0 16px 30px -12px rgba(251, 192, 45, .75); transition: transform .15s ease-out; }
.go svg.i { width: 18px; height: 18px; transition: transform .15s ease-out; }
.go:hover { transform: translateY(-2px); }
.go:hover svg.i { transform: translateX(3px); }
.also { color: var(--on-night); text-decoration-color: rgba(255, 255, 255, .4); }
.calm { display: inline-flex; align-items: center; gap: 8px; color: var(--h-tasks); font-weight: 600; }
.lobes { list-style: none; display: flex; flex-wrap: wrap; gap: 14px clamp(10px, 1vw, 28px); margin: auto 0 0; padding: 0; }
.lobes a { display: grid; gap: 0; padding-left: 11px; white-space: nowrap; border-left: 3px solid var(--hue); border-radius: 2px; color: #cfe4da; font-size: 13px; text-decoration: none; }
.lobes strong { color: #fff; font-size: 24px; font-weight: 700; line-height: 1.2; letter-spacing: -.04em; font-variant-numeric: tabular-nums; }
.lobes a:hover span { color: #fff; text-decoration: underline; text-underline-offset: 3px; }
.hero-brain { position: relative; display: grid; place-items: center; width: clamp(420px, 38vw, 760px); }
.hero-brain p { position: absolute; right: 28px; bottom: 20px; margin: 0; color: var(--on-night-2); font-size: 12px; }
.hero-brain .brain { --size: clamp(400px, 34vw, 600px); margin: -30px 0; }

.tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin: 0 0 40px; }
.tile { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 236px; padding: 22px; border-radius: 24px; background: var(--panel); box-shadow: var(--shadow-card); color: var(--ink); text-decoration: none; }
.tile h2 { margin: 0; padding-right: 44px; font-size: 15px; font-weight: 600; letter-spacing: -.01em; }
.tile.lilac, .tile.sky, .tile.mint, .tile.coral { color: var(--block-ink); box-shadow: 0 1px 0 rgba(255, 255, 255, .75) inset, 0 22px 36px -26px var(--glow); transition: transform .18s ease-out, box-shadow .18s ease-out; }
.tile.lilac { --glow: #6d4fd0; background: linear-gradient(165deg, #dccfff, #b49bfa) #c3affb; } .tile.sky { --glow: #2f7fc9; background: linear-gradient(165deg, #c9e6ff, #82c0fb) #a5d2fd; }
.tile.mint { --glow: #1c9366; background: linear-gradient(165deg, #c4f7de, #6fe0ae) #98ecc5; } .tile.coral { --glow: #c2452d; background: linear-gradient(165deg, #ffd3c9, #ff9b87) #ffb7a7; }
a.tile:hover { transform: translateY(-4px); box-shadow: 0 1px 0 rgba(255, 255, 255, .75) inset, 0 30px 40px -24px var(--glow); }
.door { position: absolute; right: 16px; top: 16px; display: grid; place-items: center; width: 34px; height: 34px; border-radius: 50%; background: var(--block-ink); color: #fff; transition: transform .18s ease-out; }
.door svg.i { width: 17px; height: 17px; vertical-align: 0; }
a.tile:hover .door { transform: rotate(45deg); }
.tile-number { margin-top: 14px; font-size: clamp(44px, 3.6vw, 64px); font-weight: 700; line-height: 1; letter-spacing: -.06em; font-variant-numeric: tabular-nums; }
.tile-number small { font-size: .5em; font-weight: 600; letter-spacing: -.03em; }
.tile-note { margin-top: 8px; font-size: 13px; font-weight: 500; }
.tile .spark { flex: 1; min-height: 56px; max-height: 120px; margin-top: 18px; fill: var(--block-ink); }
.blocks { display: grid; grid-template-columns: repeat(10, minmax(0, 1fr)); gap: 4px; margin-top: auto; }
.blocks i { height: 26px; border-radius: 6px; background: rgba(16, 32, 27, .16); }
.blocks i.on { background: var(--block-ink); }
.gauge { position: relative; width: min(100%, 240px); margin: 14px auto 0; }
.gauge svg { display: block; width: 100%; }
.gauge path { fill: var(--block-ink); }
.gauge path.in_review { fill: #fff; } .gauge path.blocked { fill: #a3160c; }
.gauge-text { position: absolute; inset: auto 0 0; display: grid; justify-items: center; font-size: 12px; font-weight: 500; }
.gauge-text strong { font-size: 34px; font-weight: 700; line-height: 1.05; letter-spacing: -.05em; }
.tile.mint .tile-note, .tile.coral .tile-note { margin-top: auto; text-align: center; }
.people-tile .card { margin: 0; padding: 0; border: 0; background: none; box-shadow: none; }
.people-tile .card.attn { padding: 14px; background: var(--signal-soft); }
.people-tile { justify-content: flex-start; }
.people-tile > .card.flush { display: flex; flex-direction: column; flex: 1; overflow: visible; }
.people-tile ul.people { max-height: 224px; overflow-y: auto; scrollbar-width: thin; }
.people-tile ul.people li { align-items: center; padding: 10px 0; }
.people-tile .person-top { justify-content: space-between; }
.people-tile ul.people li + li { border-top: 1px solid var(--line); }
.people-tile .people > li > .av { width: 38px; height: 38px; border-radius: 13px; }
.people-tile .card-foot { margin-top: auto; padding: 10px 0 0; border-top: 0; }
.twin { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 560px), 1fr)); gap: 0 20px; align-items: start; }
.section-head { display: flex; align-items: baseline; gap: 12px; margin: 32px 0 12px; }
.section-head h2 { margin: 0; }
.section-head a, .section-head .aside { margin-left: auto; font-size: 13px; }
.section-head .aside + a { margin-left: 0; }
.attention .section-head { margin-top: 0; }
ul.people { list-style: none; margin: 0; padding: 0; }
ul.people li { display: flex; gap: 10px; padding: 12px 16px; }
.person { flex: 1; min-width: 0; }
.person-top { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; }
.person-top strong { font-weight: 600; white-space: nowrap; }
.person .seen, .person-sub { color: var(--muted); font-size: 13px; }

/* ---- Projects ---- */
ul.chats { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 460px), 1fr)); gap: 16px; }
.chat { position: relative; display: flex; flex-wrap: wrap; align-content: flex-end; gap: 14px; align-items: center; height: 100%; min-height: 300px; padding: 24px; border-radius: 26px; overflow: clip; background: radial-gradient(60% 70% at 72% 26%, rgba(95, 227, 171, .22), transparent 70%), var(--night); box-shadow: var(--shadow-night); color: var(--on-night); text-decoration: none; transition: transform .18s ease-out; }
.chat:hover { transform: translateY(-4px); }
.chat-brain { position: absolute; right: 6px; top: 2px; width: 270px; }
.chat .av.lg { width: 48px; height: 48px; border-radius: 16px; font-size: 20px; }
.chat-body { position: relative; flex: 1 1 70%; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; }
.chat-top, .chat-bottom { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.chat-name { font-size: 24px; font-weight: 700; letter-spacing: -.04em; line-height: 1.2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat .time { color: var(--on-night-2); font-size: 13px; white-space: nowrap; }
.chat .preview { color: #cfe4da; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; color: var(--on-night-2); font-size: 13px; }
.chat-meta strong { color: #fff; font-weight: 600; }
.chat-meta .pill { color: #ffb9ac; }
.chat-meta .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }

/* ---- Board: one flat tint per status ---- */
.board { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(196px, 1fr); gap: 12px; align-items: start; overflow-x: auto; padding-bottom: 8px; }

.col { background: linear-gradient(180deg, color-mix(in srgb, var(--hue) 9%, var(--tint, var(--lane))), var(--tint, var(--lane)) 120px); border: 1px solid color-mix(in srgb, var(--hue) var(--lane-edge), transparent); border-radius: 22px; padding: 12px; min-width: 0; box-shadow: 0 1px 0 rgba(255, 255, 255, .3) inset; }
.col h3 { display: flex; align-items: center; gap: 8px; margin: 4px 6px 14px; font-size: 16px; font-weight: 700; letter-spacing: -.02em; }
.col-icon { display: inline-grid; place-items: center; flex: none; width: 16px; height: 16px; color: var(--hue, var(--muted)); }
.col-icon svg.i { width: 16px; height: 16px; vertical-align: 0; }
.col h3 .count { margin-left: auto; color: var(--ink-2); font-size: 13px; font-weight: 500; font-variant-numeric: tabular-nums; }
.col-empty { margin: 0; padding: 4px 6px 8px; color: var(--ink-2); font-size: 13px; }
.col-cards { display: grid; gap: 8px; max-height: min(72vh, 900px); overflow-y: auto; overscroll-behavior: contain; scroll-padding-top: 10px; scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; }
.col-more { display: block; margin: 8px 0 0; padding: 6px; border-radius: 6px; font-size: 13px; text-align: center; }
a.col-more:hover { text-decoration-color: currentColor; }
.board-result { margin: 0; }
.task { display: grid; gap: 6px; background: var(--panel); border: 1px solid transparent; border-radius: 14px; padding: 16px; margin-bottom: 8px; box-shadow: var(--shadow-card); color: var(--ink); text-decoration: none; transition: border-color .15s ease-out, transform .15s ease-out; }
.task:last-child, .col-cards .task { margin-bottom: 0; }
.task:hover { border-color: var(--hue, var(--muted)); transform: translateY(-2px); }
.task .tags { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; }
.tag { font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
.tag.key { font-weight: 500; }
.tag.review { margin-left: auto; color: var(--signal-text); font-weight: 500; }
.task .title { font-size: 15px; font-weight: 600; letter-spacing: -.01em; line-height: 1.4; overflow-wrap: anywhere; }
.task .desc { color: var(--muted); font-size: 13px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
/* What is proven: one mark per acceptance criterion, never a percentage. */
.proof { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; color: var(--muted); font-size: 13px; }
.proof.all { flex-wrap: nowrap; align-items: flex-start; color: var(--ok); }
.proof svg.i { margin-top: 2px; }
.marks { display: inline-flex; gap: 3px; }
.marks i { width: 12px; height: 6px; border-radius: 3px; background: var(--line-strong); }
.marks i.on { background: var(--ok); }
.last-step { color: var(--ink-2); font-size: 13px; }
.task-foot { display: flex; align-items: center; gap: 6px; margin-top: 2px; min-width: 0; color: var(--muted); font-size: 13px; }
.task-foot .who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-foot .when, .task-foot .working { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; white-space: nowrap; }
.task-foot .working { color: var(--ink); font-weight: 500; }
.task .meta { color: var(--muted); font-size: 13px; }
/* In a narrow lane the agent's name matters more than the time; the task page has both. */
.col { container-type: inline-size; }
@container (max-width: 230px) { .task-foot .when { display: none; } }
.idle { padding: 24px; border-radius: 20px; background: var(--lane); }
.idle h3 { margin: 0 0 4px; font-size: 15px; }
.idle p { margin: 0 0 14px; max-width: 60ch; color: var(--muted); }

/* Recent activity: one line per event. */
.timeline { list-style: none; margin: 0; padding: 6px 20px; background: var(--panel); border-radius: 20px; box-shadow: var(--shadow-card); }
.tl { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 8px 0; }
.tl + .tl { border-top: 1px solid var(--line); }
.tl-mark { display: grid; place-items: center; width: 20px; height: 20px; color: var(--muted); }
.tl-mark svg.i { vertical-align: 0; }
.tl-body { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tl-line strong { font-weight: 600; }
.tl-line a.ref-link { font-weight: 500; font-variant-numeric: tabular-nums; }
.tl-title { margin-left: 8px; color: var(--muted); }
.tl-when { color: var(--faint); font-size: 13px; white-space: nowrap; }

/* The way of a task: the stages it really went through, when, and who moved it. */
.journey { list-style: none; margin: 0 0 12px; padding: 20px; display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); }
.journey li { position: relative; display: grid; align-content: start; gap: 1px; padding-right: 12px; color: var(--muted); font-size: 13px; }
.journey li:not(:last-child)::before { content: ""; position: absolute; top: 11px; left: 24px; right: 0; border-top: 2px solid var(--line); }
.journey li.past::before { border-top-color: var(--ok); }
.j-mark { position: relative; display: grid; place-items: center; width: 24px; height: 24px; margin-bottom: 8px; border-radius: 50%; border: 2px solid var(--line-strong); background: var(--panel); }
.j-mark svg.i { width: 14px; height: 14px; stroke-width: 2.6; vertical-align: 0; }
.journey .past .j-mark { border-color: var(--ok); background: var(--ok); color: var(--panel); }
.journey .here .j-mark { border-color: var(--hue); background: var(--hue); color: var(--panel); box-shadow: 0 0 0 4px color-mix(in srgb, var(--hue) 22%, transparent); }
.journey strong { color: var(--ink-2); font-size: 14px; font-weight: 600; }
.journey .next strong { color: var(--muted); font-weight: 500; }
.journey .here strong { color: var(--ink); }
.timeline.plainer { padding: 8px 0 0; background: none; box-shadow: none; border-radius: 0; }
.timeline.plainer .tl-mark { color: var(--faint); }

/* ---- Task page: content and a details column ---- */
.issue { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0 32px; }
@media (min-width: 1100px) { .issue { grid-template-columns: minmax(0, 1fr) 300px; align-items: start; } .issue > .details { position: sticky; top: 76px; } }
.details ul.plain { list-style: none; padding: 0; display: grid; gap: 6px; }
.issue-main > h2:first-child, .issue-main > .card:first-child { margin-top: 0; }
.card.details { padding: 18px 20px; }
.details h2 { margin: 0 0 12px; font-size: 14px; }
dl.props, dl.facts { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; margin: 0; font-size: 13px; }
dl.props dt, dl.facts dt { color: var(--muted); }
dl.props dd, dl.facts dd { margin: 0; overflow-wrap: anywhere; }
ul.checklist { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 8px; }
ul.checklist li { display: flex; gap: 8px; align-items: flex-start; }
.check { display: inline-grid; place-items: center; flex: none; width: 18px; height: 22px; }
.check svg.i { width: 16px; height: 16px; stroke-width: 2.4; vertical-align: 0; }
.check.yes { color: var(--ok); }
.check.no { color: var(--bad); }

/* ---- Handoff notes ---- */
.messages { display: grid; gap: 0; padding: 4px 20px; background: var(--panel); border-radius: 20px; box-shadow: var(--shadow-card); }
.msg { display: flex; align-items: flex-start; gap: 12px; padding: 16px 0; }
.msg + .msg { border-top: 1px solid var(--line); }
.bubble { min-width: 0; max-width: 76ch; }
.msg-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; margin-bottom: 2px; }
.msg-head .who { font-weight: 600; }
.msg .bubble { flex: 1; max-width: none; }
.msg-ref { margin-left: auto; text-decoration: none; }
.msg-text { max-width: 80ch; }
.chip { font-size: 13px; }
.msg-text { white-space: pre-wrap; overflow-wrap: anywhere; }

/* ---- Records shown in full under a phase ---- */
.entry-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; margin-bottom: 6px; }
.entry-head h3 { flex: 1; min-width: 12em; margin: 0; font-size: 15px; }

/* ---- Long lists: tabs, search, filters on demand, pages ---- */
.list-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; margin: 0 0 14px; }
.segmented { display: inline-flex; gap: 2px; padding: 3px; border-radius: 9px; background: var(--lane); max-width: 100%; overflow-x: auto; scrollbar-width: none; }
.segmented a, .segmented strong { padding: 4px 12px; border-radius: 6px; font-size: 13px; line-height: 22px; color: var(--ink-2); text-decoration: none; white-space: nowrap; }
.segmented a:hover { color: var(--ink); }
.segmented strong { background: var(--panel); color: var(--ink); font-weight: 600; box-shadow: var(--shadow-card); }
.segmented .n { margin-left: 2px; color: var(--muted); font-weight: 500; font-variant-numeric: tabular-nums; }
.filters { position: relative; display: flex; gap: 8px; margin-left: auto; flex: 0 1 30em; min-width: 0; }
.list-bar > .filters:first-child { margin-left: 0; }
.filters .field { flex: 1; min-width: 0; }
.filters input[type=search] { width: 100%; }
.more-filters > summary { display: inline-flex; align-items: center; gap: 8px; padding: 0 12px; list-style: none; font-weight: 500; white-space: nowrap; user-select: none; }
.more-filters > summary::-webkit-details-marker { display: none; }
.more-filters > summary:hover, .more-filters[open] > summary { border-color: var(--muted); }
.more-filters .count { min-width: 18px; padding: 0 5px; border-radius: 9px; background: var(--ink); color: var(--canvas); font-size: 12px; font-weight: 600; line-height: 18px; text-align: center; }
.filter-panel { position: absolute; z-index: 5; right: 0; top: 44px; width: min(320px, calc(100vw - 32px)); display: grid; gap: 14px; padding: 18px; border: 1px solid var(--line); border-radius: 20px; background: var(--panel); box-shadow: var(--shadow-over); }
.filter-field { display: grid; gap: 4px; font-size: 13px; }
.filter-field > span { color: var(--muted); }
.filters .filter-panel select, .filters .filter-panel input[type=date] { width: 100%; min-width: 0; padding: 0 8px; border-color: var(--line-strong); }
.filter-panel .toggle { display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; }
.filter-panel .toggle input { margin: 0; width: 16px; height: 16px; }
.filter-panel button { justify-content: center; }
.chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 0 0 14px; font-size: 13px; }
.chip-x { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; padding: 3px 8px 3px 10px; border-radius: 8px; background: var(--ink); color: var(--canvas); text-decoration: none; overflow-wrap: anywhere; }
.chip-x svg.i { width: 14px; height: 14px; vertical-align: 0; }
.chip-x:hover { background: var(--ink-2); }
.chips .clear { margin-left: 4px; color: var(--ink-2); }
.pager { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 24px; margin: 4px 0 24px; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.sizes, .page-numbers { display: inline-flex; align-items: center; gap: 2px; }
.sizes > span { margin-right: 6px; }
.page-numbers { margin-left: auto; }
.pager a, .pager strong, .pager .off, .pager .gap { display: inline-grid; place-items: center; min-width: 32px; height: 32px; padding: 0 8px; border-radius: 8px; color: var(--ink-2); text-decoration: none; }
.pager a:hover { background: var(--panel); color: var(--ink); }
.pager strong { background: var(--panel); color: var(--ink); font-weight: 600; box-shadow: var(--shadow-card); }
.pager .off { opacity: .35; }
.by { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }

/* ---- Tables ---- */
.scroll { overflow-x: auto; margin-bottom: 12px; padding: 14px 20px 6px; background: var(--panel); border-radius: 20px; box-shadow: var(--shadow-card); }
.card .scroll { padding: 0; background: none; box-shadow: none; }
tr:last-child td { border-bottom: 0; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 10px 16px 10px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
th { padding-top: 0; font-size: 13px; color: var(--muted); font-weight: 500; }
td:last-child, th:last-child { padding-right: 0; }
td.num, th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
td strong { overflow-wrap: normal; }
/* Record tables: the whole row is the link of its title. */
.scroll.rows { padding: 0; }
.rows th { padding: 12px 16px 10px; white-space: nowrap; }
.rows td { padding: 13px 16px; }
.rows th:not(:first-child), .rows td:not(:first-child) { padding-left: 0; }
.rows td:last-child, .rows th:last-child { padding-right: 20px; }
.rows th:first-child, .rows td:first-child { padding-left: 20px; }
.rows tbody tr { position: relative; }
.rows tbody tr:hover { background: var(--hover); }
.rows td:not(.cell-main) { color: var(--ink-2); font-size: 13px; white-space: nowrap; line-height: 22px; }
.cell-main { width: 100%; }
.cell-title, .cell-sub { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; max-width: 92ch; }
.cell-title { font-weight: 500; text-decoration: none; }
.cell-title::after { content: ""; position: absolute; inset: 0; }
.cell-title:focus-visible { outline: 0; }
.rows tr:has(.cell-title:focus-visible) { outline: 2px solid var(--ink); outline-offset: -2px; border-radius: 6px; }
.rows tr:hover .cell-title { text-decoration: underline; text-decoration-color: var(--line-strong); }
.cell-sub { margin-top: 2px; color: var(--muted); font-size: 13px; }
tr.superseded .cell-title, tr.rejected .cell-title { color: var(--muted); }
.req-kind { color: var(--muted); font-weight: 500; }
details.card > summary { font-weight: 500; }
details.card > .scroll.rows { margin: 10px -16px 0; }
.text.lead { font-size: 16px; line-height: 1.6; }

/* What a page is for, in three short parts; the parts of a relay follow one another. */
.explain, .relay { list-style: none; margin: 0 0 28px; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px 36px; }
.explain strong, .relay strong { font-weight: 600; }
.explain p, .relay p { margin: 2px 0 0; max-width: 44ch; color: var(--muted); font-size: 13px; }
.explain li { padding-left: 14px; border-left: 2px solid var(--line-strong); }
.relay { counter-reset: step; }
.relay li { position: relative; counter-increment: step; padding-top: 34px; }
.relay li::before { content: counter(step); position: absolute; top: 0; left: 0; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: var(--l-in_progress); color: var(--s-in_progress); font-size: 13px; font-weight: 600; }
.relay li:not(:last-child)::after { content: ""; position: absolute; top: 12px; left: 34px; right: -26px; border-top: 2px solid var(--line-strong); border-radius: 1px; }

/* Questions that wait for the person: a message with the reply right under it. */
.asks { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 480px), 1fr)); gap: 16px; align-items: stretch; margin-bottom: 20px; }
.ask { display: flex; flex-direction: column; gap: 14px; max-width: 980px; padding: 22px; border-radius: 24px; background: var(--panel); box-shadow: var(--shadow-card); }
.ask-head { display: flex; align-items: center; gap: 10px; font-size: 13px; }
.ask-head .av { width: 38px; height: 38px; border-radius: 13px; }
.ask-head > .turn, .ask-head > .ref { margin-left: auto; text-decoration: none; }
.ask .q-text { font-size: 20px; font-weight: 600; line-height: 1.4; letter-spacing: -.025em; overflow-wrap: anywhere; white-space: pre-line; max-width: 60ch; }
.q-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; color: var(--muted); font-size: 13px; }
.q-meta:empty { display: none; }
.reply { margin-top: auto; padding: 6px; border-radius: 18px; background: var(--sunken); box-shadow: 0 1px 2px rgba(12, 38, 30, .14) inset; transition: box-shadow .15s ease-out; }
.reply:focus-within { box-shadow: 0 0 0 2px var(--ink) inset; }
.reply textarea { display: block; width: 100%; min-height: 84px; padding: 10px 12px; border: 0; outline: 0; background: none; color: var(--ink); font: inherit; font-size: 15px; resize: vertical; field-sizing: content; max-height: 50vh; }
.reply textarea::placeholder { color: var(--muted); }
/* The deck: the open questions one at a time, in the middle of the screen, over the list. */
.deck-start { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 18px; margin: 0 0 20px; color: var(--muted); font-size: 13px; }
.deck-start > span { flex: 1 1 260px; max-width: 64ch; }
.deck-open, .deck-save { display: inline-flex; align-items: center; justify-content: center; gap: 10px; height: 50px; padding: 0 22px; border: 0; border-radius: 16px; background: linear-gradient(180deg, #ffd96b, var(--signal)); color: var(--on-signal); font: inherit; font-size: 15px; font-weight: 700; text-decoration: none; cursor: pointer; box-shadow: 0 1px 0 rgba(255, 255, 255, .75) inset, 0 14px 26px -14px rgba(190, 130, 0, .9); transition: transform .15s ease-out; }
.deck-open:hover, .deck-save:hover { transform: translateY(-1px); }
.scrim:has(+ .deck) { background: rgba(8, 18, 14, .86); backdrop-filter: blur(16px); }
html:has(.deck) { overflow: hidden; }
/* The browser's page change takes no clicks while it runs, so the deck has its own: a card put away to the side and the next one coming up. */
html:has(.deck), body:has(.deck) :is(.mast, .pnav a) { view-transition-name: none; }
html:has(.deck)::view-transition { pointer-events: none; }
dialog.deck { position: fixed; z-index: 41; inset: 0; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: none; color: var(--ink); overflow: auto; }
.deck-top { position: relative; display: flex; align-items: center; justify-content: center; gap: 18px; min-height: 84px; padding: 20px 80px; color: #fff; }
.deck-top p { margin: 0; font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
.deck-marks { display: flex; flex-wrap: wrap; gap: 6px; list-style: none; margin: 0; padding: 0; }
.deck-marks li { width: 22px; height: 5px; border-radius: 3px; background: rgba(255, 255, 255, .28); }
.deck-marks li.here { background: var(--signal); }
.deck-close, .deck-go { display: grid; place-items: center; flex: none; padding: 0; border: 1px solid rgba(255, 255, 255, .26); background: rgba(255, 255, 255, .1); color: #fff; cursor: pointer; transition: background .15s ease-out; }
.deck-close { position: absolute; top: 20px; right: 24px; width: 44px; height: 44px; border-radius: 14px; }
.deck-go { width: 56px; height: 56px; border-radius: 50%; }
.deck-go svg.i { width: 26px; height: 26px; }
.deck-close:hover, .deck-go:hover { background: rgba(255, 255, 255, .24); }
.deck button:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
.deck-card button:focus-visible, .deck-card a:focus-visible { outline-color: var(--ink); }
.deck-table { grid-row: 2; display: flex; align-items: center; justify-content: center; gap: 28px; padding: 12px 24px 28px; }
.deck-pile { position: relative; flex: 0 1 680px; min-width: 0; margin: auto 0; }
/* The cards still to come lie under this one. */
.deck-pile.two::before, .deck-pile.three::before, .deck-pile.three::after { content: ""; position: absolute; inset: 0; border-radius: 28px; background: color-mix(in srgb, var(--panel) 62%, #0d1f18); transform: translateY(14px) rotate(1.4deg); }
.deck-pile.three::after { z-index: -1; background: color-mix(in srgb, var(--panel) 38%, #0d1f18); transform: translateY(24px) rotate(-1.8deg); }
.deck-pile { isolation: isolate; }
.deck-card { position: relative; z-index: 1; display: flex; flex-direction: column; gap: 16px; padding: 28px; border-radius: 28px; background: var(--panel); box-shadow: 0 0 0 1px rgba(255, 255, 255, .1), 0 30px 60px -24px rgba(0, 0, 0, .6); }
.deck.moved .deck-card { animation: deck-up .26s cubic-bezier(.2, .8, .2, 1) both; }
.deck.moved.back .deck-card { animation-name: deck-up-left; }
.deck-gone { position: absolute; inset: 0; z-index: 2; border-radius: 28px; background: var(--panel); pointer-events: none; animation: deck-away .24s cubic-bezier(.4, 0, .9, .6) both; }
.deck.back .deck-gone { animation-name: deck-away-right; }
@keyframes deck-away { from { opacity: .95; } to { opacity: 0; visibility: hidden; transform: translateX(-60%) rotate(-9deg); } }
@keyframes deck-away-right { from { opacity: .95; } to { opacity: 0; visibility: hidden; transform: translateX(60%) rotate(9deg); } }
@keyframes deck-up { from { opacity: 0; transform: translateY(22px) scale(.96); } }
@keyframes deck-up-left { from { opacity: 0; transform: translateX(-22%) rotate(-4deg); } }
.deck-card .ask-head > a { margin-left: auto; text-decoration: none; }
.deck-card .q-text { font-size: 22px; font-weight: 600; line-height: 1.4; letter-spacing: -.025em; overflow-wrap: anywhere; white-space: pre-line; max-height: 40vh; overflow: auto; }
.deck-card .reply { margin: 0; }
.deck-card .reply textarea { min-height: 112px; max-height: 40vh; }
.deck-actions { display: flex; gap: 10px; }
.deck-save { flex: 1; }
.deck-pass { flex: none; height: 50px; padding: 0 26px; border: 1px solid var(--line-strong); border-radius: 16px; background: none; color: var(--ink); font: inherit; font-size: 15px; font-weight: 600; cursor: pointer; }
.deck-pass:hover { background: var(--hover); }
.deck-note { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.4; }
.deck-problem { margin: 0; padding: 10px 14px; border-radius: 12px; background: var(--signal-soft); font-size: 14px; }
.deck-saved { position: fixed; left: 50%; bottom: 22px; z-index: 2; display: flex; align-items: center; gap: 10px; margin: 0; padding: 10px 18px; border-radius: 14px; background: #fff; color: #12251d; font-size: 14px; font-weight: 500; transform: translateX(-50%); animation: deck-note 3.6s ease-in both; }
.deck-saved:is(:hover, :focus-within) { animation-play-state: paused; }
.deck-saved svg.i { color: #1a7f4e; }
.deck-saved a { color: inherit; }
@keyframes deck-note { 0%, 82% { opacity: 1; visibility: visible; } 100% { opacity: 0; visibility: hidden; } }
.deck-card.done { align-items: center; max-width: 480px; margin: auto; padding: 40px 36px; text-align: center; }
.deck-card.done > svg.i { width: 44px; height: 44px; color: var(--ok); }
.deck-card.done h2 { margin: 0; font-size: 22px; }
.deck-card.done p { margin: 0; color: var(--ink-2); }
.deck-card.done p:empty { display: none; }
.deck-card.done .deck-actions { flex-wrap: wrap; justify-content: center; }
.ask-answer { display: grid; gap: 4px; margin-top: auto; padding-top: 12px; border-top: 1px solid var(--line); color: var(--muted); font-size: 13px; }
.ask-answer .button { justify-self: start; }
.ask-answer code { padding: 8px 10px; border-radius: 8px; color: var(--ink); user-select: all; }
/* An answered question reads as a conversation: the agent on the left, you on the right. */
.thread { display: grid; gap: 14px; }
.thread h2 { margin: 0 0 4px; font-size: 13px; font-weight: 500; letter-spacing: 0; }
.said-q { display: flex; align-items: flex-end; gap: 12px; max-width: 86%; }
.said-q > div, .said-a { padding: 18px 22px; border-radius: 24px 24px 24px 6px; background: var(--panel); box-shadow: var(--shadow-card); overflow-wrap: anywhere; }
.said-q h2 { color: var(--muted); }
.said-a { justify-self: end; max-width: 80%; border-radius: 24px 24px 6px 24px; background: var(--night); color: var(--on-night); box-shadow: var(--shadow-night); }
.thread .text { white-space: pre-wrap; }
.way { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 4px 16px; list-style: none; margin: 0; padding: 0 6px; color: var(--muted); font-size: 13px; }
.way li, p.way { display: flex; align-items: center; gap: 6px; }
.way.read svg.i { color: var(--ok); }
.way.read { color: var(--ink); }
.qa-list { list-style: none; margin: 0 0 12px; padding: 0; }
.qa-list > li + li { border-top: 1px solid var(--line); }
.qa { display: grid; grid-template-columns: 3.4em minmax(0, 1fr); gap: 4px; padding: 14px 20px; color: var(--ink); text-decoration: none; }
.qa:hover { background: var(--hover); }
.qa-body { display: grid; gap: 3px; }
.qa-text { font-weight: 500; max-width: 88ch; }
.qa-excerpt { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; max-width: 92ch; padding-left: 10px; border-left: 2px solid var(--ok); color: var(--ink-2); }
.qa-meta { color: var(--muted); font-size: 13px; }

/* The journal: days as headings, one row per event, its raw data on demand. */
h2.day-title { margin: 22px 0 8px; color: var(--muted); font-size: 14px; }
.events { list-style: none; margin: 0 0 12px; padding: 0; }
.events > li + li { border-top: 1px solid var(--line); }
.events > li:target { outline-offset: -2px; }
.ev { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 10px 20px; list-style: none; }
.ev::-webkit-details-marker { display: none; }
.ev:hover { background: var(--hover); }
.ev-line { overflow-wrap: anywhere; }
.ev-line strong { font-weight: 600; }
.ev-more { padding: 2px 20px 14px 52px; }

/* ---- Charts, drawn on the server (charts.ts) ---- */
.s1 { --hue: var(--c1); } .s2 { --hue: var(--c2); }
.r1 { --hue: var(--c7); } .r2 { --hue: var(--c2); } .r3 { --hue: var(--c1); } .r4 { --hue: var(--c3); } .r5 { --hue: var(--c4); } .r6 { --hue: var(--c6); } .r7 { --hue: var(--c5); } .r8 { --hue: var(--c8); }
.p-waiting, .p-active { --hue: var(--s-in_progress); } .p-to_verify { --hue: var(--s-in_review); } .p-on_hold { --hue: var(--c8); } .p-planned { --hue: var(--c2); } .p-empty { --hue: var(--line-strong); } .p-done { --hue: var(--s-done); }
.hue { display: inline-block; flex: none; width: 10px; height: 10px; border-radius: 3px; background: var(--hue, var(--muted)); }
.chart-card { padding: 18px 20px; }
.chart-card > h3 { margin: 0 0 14px; }
.chart { margin: 0; }
.chart figcaption { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px 20px; margin-bottom: 18px; font-weight: 600; }
.legend { list-style: none; display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0; padding: 0; color: var(--ink-2); font-size: 13px; font-weight: 400; }
.legend li { display: inline-flex; align-items: center; gap: 6px; }
.legend b { font-weight: 600; font-variant-numeric: tabular-nums; }
.split-legend { margin-top: 10px; }
.plot { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0 10px; }
.y-axis { display: flex; flex-direction: column; justify-content: space-between; margin: -9px 0; color: var(--muted); font-size: 12px; line-height: 18px; text-align: right; font-variant-numeric: tabular-nums; }
.plot-area { position: relative; height: 168px; }
.canvas { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.canvas .grid { stroke: var(--line); stroke-width: 1; vector-effect: non-scaling-stroke; }
.days { position: absolute; inset: 0; display: flex; }
.day { position: relative; flex: 1 1 0; min-width: 0; border-radius: 4px; color: inherit; }
.day:hover { background: color-mix(in srgb, var(--ink) 6%, transparent); }
.stackbar { position: absolute; inset: 0; margin: 0 auto; width: 70%; max-width: 24px; display: flex; flex-direction: column; justify-content: flex-end; gap: 2px; }
.seg { display: block; flex: none; background: var(--hue); }
.seg:first-child { border-radius: 4px 4px 0 0; }
.tip { position: absolute; z-index: 3; top: 0; left: calc(100% + 6px); display: none; gap: 2px; padding: 8px 10px; border-radius: 8px; background: var(--ink); color: var(--canvas); font-size: 12px; line-height: 1.5; white-space: nowrap; pointer-events: none; }
.tip.left { left: auto; right: calc(100% + 6px); }
.tip strong { font-weight: 600; }
.day:hover .tip, .day:focus-visible .tip { display: grid; }
.x-axis { grid-column: 2; display: flex; height: 26px; padding-top: 6px; color: var(--muted); font-size: 12px; }
.x-axis span { flex: 1 1 0; min-width: 0; display: flex; justify-content: center; }
.x-axis span:first-child { justify-content: flex-start; } .x-axis span:last-child { justify-content: flex-end; }
.x-axis b { font-weight: 400; white-space: nowrap; }
.rank { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content max-content; gap: 12px 10px; font-size: 13px; }
.rank li { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; }
.rank-track { display: block; height: 10px; }
.rank-bar { display: block; height: 100%; border-radius: 0 4px 4px 0; background: var(--c1); }
.rank-value { font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }
.rank-note { color: var(--muted); text-align: right; font-variant-numeric: tabular-nums; }
.split { display: block; }
.split svg { display: block; width: 100%; height: 12px; border-radius: 6px; overflow: hidden; }
.split.small svg { height: 8px; border-radius: 4px; }
.split rect, .ring path { fill: var(--hue); }
.ring { position: relative; flex: none; width: 148px; height: 148px; }
.ring svg { display: block; width: 100%; height: 100%; }
.ring-text { position: absolute; inset: 0; display: grid; align-content: center; justify-items: center; color: var(--muted); font-size: 12px; }
.ring-text strong { color: var(--ink); font-size: 28px; font-weight: 600; letter-spacing: -.03em; line-height: 1.1; font-variant-numeric: tabular-nums; }
.pulse-box .card { padding: 20px; margin: 0; }
.heatmap svg { display: block; width: 100%; height: auto; max-width: 760px; margin: 0 auto; overflow: visible; }
.hm { fill: var(--sunken); background: var(--sunken); }
.hm.l1 { fill: color-mix(in srgb, var(--c1) 28%, var(--panel)); background: color-mix(in srgb, var(--c1) 28%, var(--panel)); }
.hm.l2 { fill: color-mix(in srgb, var(--c1) 50%, var(--panel)); background: color-mix(in srgb, var(--c1) 50%, var(--panel)); }
.hm.l3 { fill: color-mix(in srgb, var(--c1) 75%, var(--panel)); background: color-mix(in srgb, var(--c1) 75%, var(--panel)); }
.hm.l4 { fill: var(--c1); background: var(--c1); }
.heatmap a:hover .hm, .heatmap a:focus-visible .hm { stroke: var(--ink); stroke-width: 1.5; }
.hm-label { fill: var(--muted); font-size: 8px; }
.hm-key { display: flex; align-items: center; justify-content: flex-end; gap: 4px; max-width: 760px; margin: 12px auto 0; color: var(--muted); font-size: 12px; }
.hm-key .hm { width: 12px; height: 12px; border-radius: 3px; }
.hm-key .l0 { margin-left: 4px; } .hm-key .l4 { margin-right: 4px; }

/* ---- Savings ---- */
.savings .big { font-size: 18px; font-weight: 600; letter-spacing: -.02em; line-height: 1.25; font-variant-numeric: tabular-nums; }
.figures { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); padding: 20px 0; }
.figure { display: grid; gap: 2px; align-content: start; padding: 0 24px; }
.figure + .figure { border-left: 1px solid var(--line); }
.figure strong { font-size: 40px; font-weight: 700; letter-spacing: -.05em; line-height: 1.15; font-variant-numeric: tabular-nums; }
.figure-label { font-weight: 500; }
.figure-note { color: var(--muted); font-size: 13px; }
.duo { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 3fr); gap: 12px; }
.more-text p:first-of-type { margin-top: 10px; }

/* How tokens are counted, acted out once. The checkbox only switches between two names of the same
   animation, which plays it again. */
.explainer { margin: 32px 0; }
.again { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; color: var(--ink-2); font-size: 13px; cursor: pointer; border-radius: 4px; }
.again:hover { color: var(--ink); }
#again:focus-visible ~ .section-head .again { outline: 2px solid var(--ink); outline-offset: 3px; }
.scenes { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.scene { padding: 0 0 18px; border-radius: 20px; background: var(--panel); box-shadow: var(--shadow-card); overflow: clip; }
.scene h3 { margin: 16px 20px 4px; font-size: 15px; }
.scene p { margin: 0 20px; color: var(--muted); font-size: 13px; }
.stage { display: grid; align-content: center; gap: 10px; height: 216px; padding: 16px 20px; background: var(--l-ready); }
.scene:nth-child(2) .stage { background: var(--l-in_progress); }
.scene:nth-child(3) .stage { background: var(--l-done); }
.ask-stage { grid-template-columns: auto minmax(0, 150px); justify-content: center; gap: 36px; align-items: center; align-content: center; }
.say { padding: 8px 12px; border-radius: 12px 12px 12px 3px; background: var(--ink); }
.say code { padding: 0; background: none; color: var(--canvas); }
.sheet { list-style: none; margin: 0; padding: 14px 14px; display: grid; gap: 6px; border-radius: 8px; background: var(--panel); box-shadow: var(--shadow-card); }
.sheet li { padding: 5px 8px; border-radius: 5px; background: var(--l-ready); font-size: 13px; line-height: 1.3; }
.scene .chips4 { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px 4px; margin: 0; color: var(--ink); }
.piece { display: grid; justify-items: center; gap: 2px; }
.piece .t { padding: 5px 7px; min-width: 40px; border-radius: 6px; background: var(--panel); font: 13px/1.3 ui-monospace, "Cascadia Mono", Consolas, monospace; text-align: center; white-space: pre; }
.piece .n { color: var(--s-in_progress); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
.scene .sum { margin: 4px 0 0; color: var(--ink); font-size: 20px; font-weight: 600; text-align: center; letter-spacing: -.02em; }
.verdicts { list-style: none; width: 100%; max-width: 380px; margin: 0 auto; padding: 0; display: grid; gap: 8px; }
.verdicts li { display: grid; grid-template-columns: 20px minmax(0, 1fr); align-items: center; gap: 0 10px; padding: 7px 12px; border-radius: 8px; background: var(--panel); font-size: 13px; line-height: 1.35; }
.verdicts code { padding: 0; background: none; }
.verdicts li > span:last-child { grid-column: 2; color: var(--muted); }
.v-mark { grid-row: 1 / span 2; display: grid; color: var(--muted); }
.v-mark svg.i { width: 18px; height: 18px; vertical-align: 0; }
.verdicts .yes .v-mark { color: var(--ok); }
@keyframes play-a { from { opacity: 0; transform: translateY(10px); } }
@keyframes play-b { from { opacity: 0; transform: translateY(10px); } }
.scenes [class^="d"], .scenes [class*=" d"] { animation: play-a .45s cubic-bezier(.2, .8, .2, 1) var(--d, 0s) both; }
.still #again:not(:checked) ~ .scenes [class^="d"], .still #again:not(:checked) ~ .scenes [class*=" d"] { animation: none; }
#again:checked ~ .scenes [class^="d"], #again:checked ~ .scenes [class*=" d"] { animation-name: play-b; }

/* ---- Health ---- */
.verdict { display: flex; align-items: center; gap: 28px; padding: 24px 28px; }
.verdict h2 { margin: 0 0 4px; font-size: 20px; }
.verdict p { max-width: 64ch; }
.troubles, .passes { list-style: none; margin: 0 0 12px; padding: 0; }
.trouble { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 14px; padding: 16px 20px; }
.trouble + .trouble { border-top: 1px solid var(--line); }
.trouble h3 { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin: 0 0 4px; font-size: 15px; }
.trouble p { margin: 0 0 6px; max-width: 80ch; }
.trouble-mark { color: var(--hue); }
.trouble-mark svg.i { width: 20px; height: 20px; }
.passes { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr)); gap: 0 24px; }
.card.passes { padding: 8px 20px; }
.passes li { display: flex; gap: 10px; padding: 10px 0; }
.passes div { display: grid; align-content: start; }
.passes strong { font-weight: 600; }
.passes div span { color: var(--muted); font-size: 13px; }

/* ---- Phases: one row per phase ---- */
.phase-list { list-style: none; margin: 0 0 16px; padding: 0; }
.phase-list > li + li { border-top: 1px solid var(--line); }
.phase-row, .phase-list.compact > li { display: flex; align-items: center; gap: 10px; padding: 10px 16px; color: inherit; text-decoration: none; }
.phase-list.compact .phase-row, .phase-list.compact > li { padding: 10px 0; }
.phases-box .phase-list.compact { margin: 0; padding: 4px 20px; background: var(--panel); border-radius: 20px; box-shadow: var(--shadow-card); }
.phase-list.compact > li:has(> .phase-row) { display: block; padding: 0; }
a.phase-row:hover .phase-name { text-decoration: underline; text-underline-offset: 3px; }
.phase-key { flex: none; min-width: 2.6em; color: var(--muted); font-size: 13px; font-weight: 500; font-variant-numeric: tabular-nums; }
.phase-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.phase-name { font-weight: 500; line-height: 1.4; }
.phase-note { font-size: 13px; color: var(--muted); line-height: 1.4; }
.phase-side { flex: none; display: flex; align-items: center; gap: 16px; }
.phase-side .pill::before { content: none; }
.phase-side .pill { color: var(--muted); }
.phase-side .pill.stale { color: var(--bad); }
.phase-progress { display: inline-flex; align-items: center; justify-content: flex-end; gap: 8px; width: 128px; font-variant-numeric: tabular-nums; }
.phase-progress .split { flex: 1; }
.plan-bar { padding: 18px 20px; margin-bottom: 20px; }
.plan-bar h3 { margin: 0 0 12px; }
.split-legend + .phase-tasks { margin-top: 14px; }
.phase-tasks { list-style: none; margin: 0; padding: 0; columns: 2 340px; column-gap: 24px; }
.phase-tasks li { break-inside: avoid; }
.phase-tasks a { display: flex; align-items: center; gap: 8px; padding: 5px 0; color: inherit; text-decoration: none; }
.phase-tasks a:hover span:last-child { text-decoration: underline; text-underline-offset: 3px; }
.phase-tasks .ref { flex: none; }
.notes { overflow-wrap: anywhere; max-width: 76ch; }
.notes h4 { margin: 18px 0 6px; font-size: 14px; }
.notes h4:first-child { margin-top: 0; }
.notes p { margin: 0 0 8px; }
.notes ul, .notes ol { margin: 0 0 10px; padding-left: 22px; }
.notes li { margin: 3px 0; }

.update-banner { position: fixed; right: 24px; bottom: 24px; z-index: 40; max-width: 420px; display: flex; gap: 10px; align-items: flex-start; padding: 12px 16px; border-radius: 8px; background: var(--panel); border: 1px solid var(--line-strong); box-shadow: var(--shadow-over); }
.update-banner p { margin: 0; }
.update-banner .i { flex: none; margin-top: 3px; }
.update-banner > div { min-width: 0; display: grid; gap: 8px; }
.update-banner.consent { max-width: 460px; }
.update-banner pre, .setting-row.updates pre { margin: 0; font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; }
.update-banner .row-actions { padding: 2px 0 0; justify-content: flex-start; }
.update-links { display: flex; gap: 18px; }
.setting-row.updates .setting-value { display: grid; gap: 8px; justify-items: end; }
.untracked h3 { margin: 0 0 8px; font-size: 15px; }
.untracked ul { margin: 0 0 8px; display: grid; gap: 4px; }
p.untracked { margin: 0 0 10px; }
${SIZES}

/* ---- Settings: a menu on the left, one subject at a time on the right ---- */
.settings { display: grid; grid-template-columns: 232px minmax(0, 1fr); gap: 0 40px; align-items: start; }
.settings-menu { position: sticky; top: 76px; }
.settings-menu ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.settings-menu a { display: flex; align-items: center; gap: 12px; min-height: 40px; padding: 0 12px; border-radius: 10px; color: var(--ink-2); text-decoration: none; }
.settings-menu a svg.i { width: 18px; height: 18px; color: var(--muted); vertical-align: 0; }
.settings-menu a:hover { background: var(--lane); color: var(--ink); }
.settings-menu a.current { background: var(--panel); color: var(--ink); font-weight: 600; box-shadow: var(--shadow-card); }
.settings-menu a.current svg.i { color: var(--ink); }
.settings-back { margin-top: 16px; font-size: 13px; }
.settings-body > header { margin-bottom: 20px; }
.settings-body > header h2 { margin: 0 0 2px; font-size: 20px; }
.settings-body > header p { margin: 0; color: var(--muted); }
.setting-block { padding: 20px; margin-bottom: 12px; border-radius: 20px; background: var(--panel); box-shadow: var(--shadow-card); }
.setting-block h2 { margin: 0 0 2px; font-size: 15px; }
.setting-block > p { color: var(--muted); font-size: 13px; }
.options { list-style: none; margin: 14px 0 0; padding: 0; display: grid; gap: 12px; }
.options.three { grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); }
.options.tones { grid-template-columns: repeat(auto-fill, minmax(min(100%, 130px), 1fr)); }
.tone { flex-basis: 100%; height: 64px; border-radius: 6px; box-shadow: 0 1px 0 rgba(255, 255, 255, .25) inset; }
.options li > a, .options li.on { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 44px; padding: 10px 14px; border: 1px solid var(--line-strong); border-radius: 10px; color: var(--ink); text-decoration: none; }
.options li > a:hover { border-color: var(--muted); background: var(--hover); }
.options li.on { border-color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); }
/* A small picture of the dashboard in each theme. */
.swatch { flex-basis: 100%; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; height: 76px; padding: 10px; border-radius: 6px; background: #eff4f2; }
.swatch i { border-radius: 4px; background: #d3e3fa; } .swatch i:nth-child(2) { background: #e6daf8; } .swatch i:nth-child(3) { background: #fdebb4; }
.swatch.dark { background: #131615; } .swatch.dark i { background: #14243a; } .swatch.dark i:nth-child(2) { background: #281c3b; } .swatch.dark i:nth-child(3) { background: #33290f; }
.swatch.auto { background: linear-gradient(100deg, #eff4f2 50%, #131615 50%); } .swatch.auto i:nth-child(3) { background: #33290f; }
.card.setting-rows { padding: 0 20px; }
.setting-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: center; gap: 6px 32px; padding: 16px 0; }
.setting-row + .setting-row { border-top: 1px solid var(--line); }
.setting-row strong { font-weight: 600; }
.setting-row p { margin: 0; max-width: 60ch; color: var(--muted); font-size: 13px; }
.setting-value { text-align: right; overflow-wrap: anywhere; }
.stacked .setting-row { grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); }
.stacked .setting-value { text-align: left; }
.setting-value code { display: inline-block; max-width: 100%; }
.stores { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr)); gap: 12px; }
.card.store { display: grid; gap: 12px; margin: 0; padding: 20px; align-content: start; }
.store > * { margin: 0; }
.store-head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 12px; }
.store-head h3 { margin: 0; font-size: 16px; }
.store-head h3 a { text-decoration: none; }
.store-head h3 a:hover { text-decoration: underline; }
/* A long path keeps its end, which names the project; the whole of it is in the title. */
.store-head code { display: block; padding: 0; background: none; color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.store-size { font-size: 18px; font-weight: 600; white-space: nowrap; }
.store h4 { font-size: 14px; font-weight: 600; }
ul.counts { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 6px 16px; font-size: 13px; }
.counts li { display: flex; align-items: center; gap: 6px; }
.counts li > span:last-child { color: var(--muted); }
.counts b { font-weight: 600; font-variant-numeric: tabular-nums; }
.store dl.facts { padding-top: 12px; border-top: 1px solid var(--line); }
.card.glossary { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 18px 32px; margin-top: 0; padding: 20px; }
.glossary dt { display: flex; align-items: center; gap: 8px; font-weight: 600; }
.glossary dd { margin: 2px 0 0 18px; color: var(--muted); font-size: 13px; }
td.nowrap, .nowrap { white-space: nowrap; }

/* ---- Getting started (overview, until every step is done) ---- */
.card.start { margin: 0 0 32px; padding: 16px 20px 12px; }
.start-head { display: flex; align-items: baseline; gap: 12px; margin-bottom: 8px; }
.start-head h2 { margin: 0; }
.start-progress { color: var(--muted); font-size: 13px; }
ol.steps { list-style: none; margin: 0; padding: 0; }
ol.steps li { display: flex; gap: 10px; align-items: flex-start; padding: 6px 0; }
.step-mark { display: grid; place-items: center; width: 18px; height: 18px; flex: none; margin-top: 2px; border-radius: 50%; border: 1.5px solid var(--line-strong); }
li.done .step-mark { border-color: transparent; color: var(--ok); }
.step-mark svg.i { width: 16px; height: 16px; vertical-align: 0; }
.step-body { min-width: 0; }
.step-body > strong { font-weight: 600; }
li.done .step-body > strong { font-weight: 400; color: var(--muted); }
.step-body p { margin: 2px 0 0; max-width: 72ch; color: var(--ink-2); }
.step-body p.card-action { margin: 10px 0 4px; }

/* ---- Dialogs (server-rendered, open; no scripts) ---- */
.scrim { position: fixed; inset: 0; z-index: 40; background: rgba(12, 18, 16, .5); }
dialog.alert { position: fixed; z-index: 41; inset: 0; margin: auto; height: fit-content; width: min(520px, calc(100vw - 32px)); max-height: calc(100vh - 48px); overflow: auto; padding: 24px; border: 0; border-radius: 16px; background: var(--panel); color: var(--ink); box-shadow: var(--shadow-over); }
dialog.alert h2 { margin: 0 0 8px; font-size: 18px; }
dialog.alert p { margin: 0 0 12px; color: var(--ink-2); }
dialog.alert ul.rules { list-style: none; margin: 4px 0 12px; padding: 12px; background: var(--lane); border-radius: 6px; overflow-wrap: anywhere; }
dialog.alert.warn ul.rules { background: var(--signal-soft); }
dialog.alert ul.rules li + li { margin-top: 8px; }
dialog.alert .field-label { display: block; font-size: 13px; font-weight: 500; margin: 4px 0 6px; }
dialog.alert textarea { display: block; width: 100%; font: inherit; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--panel); color: var(--ink); resize: vertical; }
.alert-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
.alert-actions .grow { flex: 1; }

/* ---- The project's name and icon ---- */
.look { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin-bottom: 16px; padding-bottom: 16px; border-bottom: 1px solid var(--line); }
.look .av { width: 48px; height: 48px; border-radius: 14px; font-size: 20px; }
.look strong { flex: 1 1 160px; min-width: 0; font-size: 16px; overflow-wrap: anywhere; }
.look-now { display: flex; align-items: center; gap: 14px; margin: 0 0 16px; }
.look-now .av { width: 72px; height: 72px; border-radius: 20px; font-size: 30px; }
.look-now p { margin: 0; }
dialog.alert input[type="text"] { display: block; width: 100%; height: 40px; font: inherit; padding: 0 12px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--panel); color: var(--ink); }
dialog.alert.wizard pre.message { white-space: pre-wrap; overflow-wrap: anywhere; font-family: inherit; line-height: 1.5; user-select: all; cursor: pointer; }

/* ---- Connect wizard (a dialog over the overview; every step is its own page) ---- */
dialog.alert.wizard { width: min(660px, calc(100vw - 32px)); }
.wizard-head { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
.wizard-head h2 { margin: 0; flex: 1; }
a.wizard-close { display: inline-flex; padding: 6px; border-radius: 6px; color: var(--muted); }
a.wizard-close:hover { background: var(--hover); color: var(--ink); }
ol.wsteps { list-style: none; display: flex; flex-wrap: wrap; gap: 6px 20px; margin: 0 0 20px; padding: 0 0 12px; border-bottom: 1px solid var(--line); }
ol.wsteps li { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--muted); }
ol.wsteps li .n { display: inline-grid; place-items: center; min-width: 14px; font-weight: 500; font-variant-numeric: tabular-nums; }
ol.wsteps li .n svg.i { width: 14px; height: 14px; vertical-align: 0; }
ol.wsteps li.done .n { color: var(--ok); }
ol.wsteps li.current { color: var(--ink); font-weight: 600; }
ol.wsteps li.current .n { font-weight: 600; }
dialog.alert.wizard h3 { margin: 0 0 8px; font-size: 15px; }
dialog.alert.wizard h4 { margin: 16px 0 4px; font-size: 14px; }
dialog.alert.wizard pre { word-break: normal; overflow-wrap: normal; margin: 6px 0 12px; }
.choices { display: grid; gap: 8px; margin: 12px 0 4px; }
label.choice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border: 1px solid var(--line); border-radius: 6px; cursor: pointer; }
label.choice:hover { border-color: var(--line-strong); }
label.choice:has(input:checked) { border-color: var(--ink); }
label.choice.sub { margin-left: 26px; }
label.choice input { margin: 3px 0 0; width: 16px; height: 16px; flex: none; }
label.choice > span { display: grid; gap: 2px; }
label.choice strong { font-weight: 600; }
ul.state { list-style: none; margin: 8px 0 12px; padding: 0; }
ul.state li { display: flex; align-items: flex-start; gap: 10px; padding: 8px 0; font-size: 13px; }
ul.state li + li { border-top: 1px solid var(--line); }
ul.state li > span:nth-child(2) { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.state-mark { display: inline-grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; border: 1.5px solid var(--line-strong); flex: none; margin-top: 2px; }
.state-mark svg.i { width: 14px; height: 14px; vertical-align: 0; }
ul.state li.ok .state-mark { border-color: transparent; color: var(--ok); }
.state-word { font-weight: 500; white-space: nowrap; color: var(--muted); }
ul.state li.ok .state-word { color: var(--ok); }
dialog.alert p.wizard-warn, dialog.alert p.wizard-wait, dialog.alert p.wizard-ok { padding: 10px 12px; border-radius: 6px; background: var(--lane); color: var(--ink); }
dialog.alert p.wizard-warn { background: var(--signal-soft); }
dialog.alert p.wizard-ok { display: flex; gap: 8px; background: var(--ok-soft); }
dialog.alert p.wizard-ok svg.i { color: var(--ok); margin-top: 3px; }
.card-action { margin: 10px 0 0; }
.card-foot { margin: 0; padding: 10px 16px; border-top: 1px solid var(--line); font-size: 13px; }
.card-foot a { display: inline-flex; align-items: center; gap: 6px; }

${BRAIN_STYLE}
/* Between pages the lit key slides to its new place and the opening changes over; no script needed. */
@view-transition { navigation: auto; }
::view-transition-group(*) { animation-duration: .32s; animation-timing-function: cubic-bezier(.3, .8, .2, 1); }
::view-transition-old(root), ::view-transition-new(root) { animation-duration: .16s; }

/* ---- Widths ---- */
@media (min-width: 1500px) {
  .tiles { grid-template-columns: 1.35fr 1fr 1fr 1fr; }
}
@media (max-width: 1180px) {
  .hero { grid-template-columns: minmax(0, 1fr); }
  .hero-words { padding: 32px 28px; }
  .hero-brain { position: absolute; right: -150px; top: -20px; opacity: .4; }
  .hero-brain p { display: none; }
  .mast { padding-right: 36px; }
  .mast-brain { opacity: .35; right: -40px; }
  .mast > :not(.mast-brain) { position: relative; z-index: 1; }
}
@media (max-width: 860px) {
  .app { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 1fr; }
  nav.rail, .app:has(.pnav) nav.rail { position: static; height: auto; margin: 0; border-radius: 0; flex-direction: row; padding: 10px 16px; gap: 14px; overflow-x: auto; }
  .rail-list { display: flex; padding: 4px; }
  .rail-foot { margin: 0 0 0 auto; display: flex; }
  .frame { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto; align-content: start; }
  .content, .frame > .note { grid-column: 1; }
  .pnav { grid-row: auto; position: static; display: block; width: auto; height: auto; margin: 0; padding: 0; border-radius: 0 0 22px 22px; }
  .pnav-plate { display: block; height: auto; padding: 8px 8px 0; border-radius: 22px; }
  .pnav-top, .pnav-label, .pnav-spot { display: none; }
  .pnav-list { display: flex; gap: 2px; margin: 0; overflow-x: auto; padding: 0 0 8px; scrollbar-width: none; }
  .pnav-list ul { display: flex; gap: 2px; }
  .pnav li a { height: 42px; padding: 0 12px 0 6px; white-space: nowrap; }
  .topbar { padding: 12px 16px 8px; }
  h1 { font-size: 28px; }
  .page { padding: 4px 16px 32px; }
  .mast { min-height: 0; padding: 24px; margin-bottom: 20px; }
  .mast h1 { font-size: 34px; }
  .mast .crew { display: none; }
  .hero-words { padding: 28px 22px 24px; }
  .hero-text { max-width: none; }
  .said-q, .said-a { max-width: 96%; }
  .frame > .note { padding: 0 16px 24px; }
  .phase-progress { width: auto; }
  .import-preview, .card.waiting li:has(.pick) .import-preview { margin-left: 16px; }
  .settings { grid-template-columns: minmax(0, 1fr); gap: 20px; }
  .settings-menu { position: static; min-width: 0; }
  .settings-menu ul { grid-auto-flow: column; justify-content: start; overflow-x: auto; scrollbar-width: none; }
  .settings-menu a { white-space: nowrap; }
  .settings-menu li a.current { box-shadow: none; }
  .settings-back { margin-top: 4px; }
  .duo, .scenes, .explain, .relay { grid-template-columns: minmax(0, 1fr); }
  .explain, .relay { gap: 14px; }
  .relay li { padding: 0 0 0 36px; }
  .relay li:not(:last-child)::after { top: 30px; bottom: -8px; left: 11px; right: auto; border-top: 0; border-left: 2px solid var(--line-strong); }
  .journey { grid-auto-flow: row; gap: 0; }
  .journey li { padding: 0 0 18px 36px; }
  .journey li:last-child { padding-bottom: 0; }
  .j-mark { position: absolute; left: 0; top: -1px; margin: 0; }
  .journey li:not(:last-child)::before { top: 24px; bottom: 0; left: 11px; right: auto; border-top: 0; border-left: 2px solid var(--line); }
  .journey li.past::before { border-left-color: var(--ok); }
  .opt { display: none; }
  .hm-label { font-size: 14px; }
  .filters { flex: 1 1 100%; margin-left: 0; }
  .page-numbers { margin-left: 0; }
  .update-banner { left: 12px; right: 12px; bottom: 12px; max-width: none; }
  form.search input, .filters input, .filters select, .more-filters > summary, .decide-bar input.reason, a.live, form.decide button, a.button, dialog.alert button, dialog.alert a.button, .filter-panel button { height: 40px; }
}
@media (max-width: 560px) {
  .item.pick { flex-wrap: wrap; }
  .item.pick .pick-body { flex-basis: calc(100% - 40px); }
  .row-actions { width: 100%; padding-left: 28px; }
  .row-actions > * { flex: 1; justify-content: center; }
  .decide-bar input.reason { flex-basis: 100%; max-width: none; }
  .decide-bar .push { display: none; }
  .decide-bar button { flex: 1 1 auto; justify-content: center; }
  .crumbs { flex-basis: 100%; }
  form.search, form.search .field { flex: 1; }
  form.search input { width: 100%; }
  .import-preview > .field { grid-template-columns: 5.5rem minmax(0, 1fr); }
  .card.waiting .item-top { flex-wrap: wrap; }
  .card.waiting .item-title { flex: 1 1 60%; }
  .tl { grid-template-columns: 20px minmax(0, 1fr); }
  .tl-body { white-space: normal; }
  .tl-when { grid-column: 2; }
  .ev { padding: 10px 16px; grid-template-columns: 20px minmax(0, 1fr); align-items: start; gap: 2px 12px; }
  .ev-more { padding: 2px 16px 14px 48px; }
  .rows td, .rows th { padding: 11px 12px; }
  .rows th:first-child, .rows td:first-child { padding-left: 16px; }
  .rows td:last-child, .rows th:last-child { padding-right: 16px; }
  .figures { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .figure + .figure { border-left: 0; border-top: 1px solid var(--line); padding-top: 16px; }
  .verdict { flex-direction: column; align-items: flex-start; gap: 16px; padding: 20px; }
  .setting-row, .stacked .setting-row { grid-template-columns: minmax(0, 1fr); }
  .setting-value { text-align: left; }
  .setting-row.updates .setting-value { justify-items: start; }
  .tiles { grid-template-columns: minmax(0, 1fr); }
  .tile { min-height: 0; }
  .tile .spark, .blocks { margin-top: 20px; }
  .deck-top { justify-content: flex-start; min-height: 72px; padding: 14px 76px 14px 20px; }
  .deck-close { top: 14px; right: 14px; }
  .deck-save { padding: 0 12px; }
  .deck-pass { padding: 0 20px; }
  .deck-marks li { width: 12px; }
  .deck-table { flex-wrap: wrap; align-content: flex-start; gap: 34px 20px; padding: 4px 14px 72px; }
  .deck-pile { order: -1; flex: 1 1 100%; margin: 0; }
  .deck-card { padding: 20px; border-radius: 24px; }
  .deck-card .q-text { font-size: 19px; }
  .chat { min-height: 0; padding-top: 170px; }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } @view-transition { navigation: none; } }
`;
