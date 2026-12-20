# ProjectBrain dashboard: design language

The dashboard (`packages/web`) is one server-rendered stylesheet with no scripts and a strict
CSP. This file says how it should look and why, so new pages fit without a redesign. The tokens
live in `packages/web/src/style.ts`; this file is the reference, the stylesheet is the truth.

## Where it comes from

The look follows conventions common to modern task-board apps, in light and dark versions, so it
feels familiar at first sight. What we take from them:

- **The app is a window.** It floats on a softly lit backdrop with large rounded corners and a deep
  shadow, so it looks like a product, not a web page.
- A **lane per column, tinted with that column's colour** (pastel in light, a dark wash of the
  same hue in dark), and **white cards** inside the lanes.
- Cards with a fixed order: a key and tags, the title, a two-line muted description, a labelled
  progress bar in the lane's colour, then a hairline and a footer with the avatar and small counts.
- **Soft tinted tags** (pale background, saturated text), never solid fills.
- A strong **icon rail** (a solid blue or black strip) next to a light menu of icon-and-label rows.
- A breadcrumb above a big bold title, the team as overlapping avatars on the right.
- Dark versions keep the same structure: near-black canvas, lanes washed with their status hue
  and a thin border of it, cards one step lighter with thin borders, a coloured glow behind.

What we leave out: stock photos as avatars, priority labels (ProjectBrain tasks have no
priority), "Ask AI" panels.

## Principles for ProjectBrain

1. **Work first.** The overview opens with what agents are doing and what waits for the person,
   shown as lanes of task cards. No metric tiles: a number without its items is not actionable.
2. **One accent.** Blue is for links, buttons, focus and the current menu row. Status has its own
   colours (below) and they mean the same thing on every page.
3. **Tint steps, not boxes.** backdrop → window → status-tinted lane → card. Side information
   sits in one quiet panel with hairline sections, not a stack of separate cards.
4. **Settings live in Settings.** The rail foot holds one theme button (light ↔ dark) and the
   settings link. Language and "follow the system" are chosen on the settings page.
5. **No scripts, nothing from the network.** Every interaction is a link or a form; dialogs are
   server-rendered pages; live refresh is a meta refresh. The typeface is served by the dashboard
   itself (`font-src 'self'`). Widths come from classes (`w0..w100`).

## Tokens

### Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--backdrop` + `--glow-a/b/c` | `#e4e8ef`, blue / violet / sky glows | `#040507`, indigo / magenta / sky glows | behind the window |
| `--canvas` | `#f8f9fb` | `#0c0e12` | the window |
| `--panel` | `#ffffff` | `#161920` | cards, menu, dialogs |
| `--rail` / `--rail-2` | `#121633` / `#1a1f45` (navy) | `#07080b` / `#0b0d12` | the project rail, a vertical gradient |
| `--sunken` | `#f2f4f7` | `#14171d` | inputs, code, count pills |
| `--hover` | `#eef1f6` | `#1c2029` | row hover |
| `--ink` / `--ink-2` / `--muted` / `--faint` | `#0e1424` / `#39435a` / `#69728a` / `#a0a7b8` | `#f2f4f8` / `#c8cdd8` / `#8e96a7` / `#5f6778` | text levels |
| `--line` / `--line-strong` / `--card-line` | `#e8ebf0` / `#d5dae3` / `#e6e9f0` | `#1f232b` / `#2e333e` / `#252a33` | hairlines, control borders, card borders |
| `--accent` / `--accent-2` | `#3a5bff` / `#7a4dff` | `#8197ff` / `#b18cff` | links, buttons, focus; the logo runs from one to the other |

Task statuses each have one hue (`--s-<status>`), used for the lane, its icon and count, the
status pill and the card's progress bar:

| Status | Light | Dark | Icon |
|---|---|---|---|
| backlog | `#7c5cdb` violet | `#a78bfa` | circle-dashed |
| ready | `#2f6fe4` blue | `#6ea0ff` | circle |
| in progress | `#e8770e` orange | `#fb9a4b` | loader |
| in review | `#0b98b3` teal | `#2fc6dd` | eye |
| done | `#1e9a52` green | `#4fd486` | circle-check |
| blocked | `#d93a3a` red | `#f47c7c` | ban |

A lane is the hue mixed into the canvas (11 % over white in light, 12 % over the canvas in dark)
with a 22 % border; text on a tint is the hue darkened (light) or lightened (dark) so it stays
readable. Other states: **waiting, proposed** amber; **rejected, stale** red; **approved,
active** green; **notes** violet.

### Type

**Be Vietnam Pro** 400 / 500 / 600 / 700, bundled as WOFF2 subsets (Latin, Latin-1, Latin
Extended-A, so Turkish works; ~97 KB in all; SIL OFL 1.1) and served at `/fonts/<weight>.woff2`.
Fallbacks: Segoe UI Variable, system-ui. Scale: 11.5 (labels) · 12–13 (meta, secondary) · 14
(body) · 14.5 (card titles) · 15.5 (sections) · 28/700 (page title, −0.028 em). Sentence case
everywhere; no all-caps labels. Numbers use tabular figures.

### Shape and space

- Radius: 6 (tags) · 8 (status icons) · 11–12 (menu rows, inputs, buttons) · 14 (task cards)
  · 16 (cards) · 18 (panels) · 20 (lanes) · 26 (the window).
- Spacing steps: 4 · 8 · 12 · 16 · 24 · 36. Card padding 14/16, lane padding 10, page gutter 36.
  The window sits 22 px from the edges of the browser.
- Shadow: soft on cards, a lift (`--shadow-lift`) on hover, a deep `--shadow-window` under the
  window. Under 860 px wide the window becomes the page again (no frame, the rail turns into a
  top strip).

## Components

- **Window** (`.app`): rounded 26, 22 px from the browser edges, `overflow: hidden`; the content
  scrolls inside (`.frame`), so the rail and the menu stay put. Light comes from inside the window:
  soft auras (`--aura-a/b/c`) behind the header that stay while the page scrolls, under a
  see-through blurred top bar.
- **Glass** (dark): cards, panels, the timeline and the project card carry a faint top highlight
  (`--surface-hi`), so surfaces catch light instead of reading as flat grey.
- **Rail** (`nav.rail`): the navy gradient strip; the logo is a gradient tile; projects are
  rounded-square avatars, the current one ringed in white with a white bar on the left;
  red badges for what waits for you.
- **Menu** (`.pnav`): the project as a small bordered card at the top, then 38 px rows with
  icon, label and count; the current row is `--accent-soft` with accent text and icon. At its
  foot, the **savings card** (`.pnav-spot`): the one bright surface of the app, a blue-violet
  gradient with the tokens ProjectBrain saved this project's agents; it links to the savings page.
- **Empty state** (`.idle`): when nothing is in progress the overview shows one card with a
  gradient icon tile, a sentence and a button to the board, not a row of empty lanes.
- **Recent activity** (`.timeline`): under the current work, the last eight meaningful journal
  events (tasks created, moved, evidence, handoff notes, decisions and rules proposed or decided,
  stale memory) with the status-coloured icon tile, who did it, the ref as a chip and the title of
  what it touched. Scans and captures stay on the journal page.
- **Page header**: breadcrumb, a 28 px title, the project's agents as overlapping avatars
  (`.crew`) on the right.
- **Lane** (`.col`): tinted with its status hue, radius 20; the header has the status icon in a
  tinted tile, the name and a tinted count pill; an empty lane has a dashed outline.
- **Task card** (`.task`): radius 14, padding 14/16; the task key and tags, title, two-line
  description, progress bar, hairline, footer (agent avatar and name, updated time). On hover it
  rises 2 px, the border takes the lane's hue and the shadow deepens.
- **Progress bar** (`.task-progress`): "Progress" and the percentage above a 6 px bar in the
  lane's hue; the width comes from a `w*` class.
- **Agent marks** (`.av.brand`): known agents show their brand mark in white on a tile of the
  brand colour (Claude orange, Gemini gradient, Cursor and Copilot black, Codex a terminal glyph…),
  sized like the letter avatars; unknown agents keep the letter avatar.
- **Working now**: a card whose agent is active gets a 3 px green ring and a "Working now" pill
  with a pulsing green dot in its footer; the agents panel shows the same dot next to the task.
- **Tag / pill**: radius 6, 11.5–12 px, 600, tinted background with status text colour.
- **Side panel** (`.panel`): one card with sections divided by hairlines.
- **Buttons and fields**: 38 px, radius 10–12; the search button is ink-filled, the filter
  button accent-filled.
- **Theme button**: one icon button; it shows the theme you would switch to. In "follow the
  system" mode the page carries both links and CSS shows the one that fits the system scheme.
- **Motion**: only in answer to the pointer (card lift, rail avatar), 180 ms; off with
  `prefers-reduced-motion`.
