# ProjectBrain dashboard: design language

The dashboard (`packages/web`) is one server-rendered stylesheet with no scripts and a strict
CSP. This file says how it should look and why, so new pages fit without a redesign. The tokens
live in `packages/web/src/style.ts`; this file is the reference, the stylesheet is the truth.

## Where it comes from

ProjectBrain is a memory, so the dashboard shows one: a brain drawn from the project's own records.
Around it stands a dark console on a light (or black) stage, like an instrument in a lit room.

- **The brain** (`brain.ts`) is the one thing to remember. One light is one record, or a stated
  number of them in a large project, so an empty project has a dark brain that fills up as agents
  work. Each kind of record has a lobe and a colour; what waits for the person is the brain stem.
  The overview shows all of it, a list page lights only its own lobe, and every project on the
  home page has its own.
- **The console**: the rail with the projects and, raised on it, the menu plate. It is dark pine in
  both themes and has real depth: a light from the upper right, a lit edge, a shadow under it. The
  current page is a key that is pressed out of the plate.
- **Page openings** (`.hero`, `.mast`) are dark plates of the same material with a large title.
- **Filled tiles** (lilac, sky, mint, coral) carry one number each, as large as the tile allows.
- From modern task boards: a lane per status, tinted with its colour, with cards of a fixed order,
  and the team as overlapping avatars.

What we leave out: stock photos as avatars, priority labels (ProjectBrain tasks have no
priority), "Ask AI" panels, decoration that says nothing about the project.

## Principles for ProjectBrain

1. **Yellow means "your turn".** `--signal` is used for one thing: something waits for the person,
   and the button that settles it. Other buttons, links and focus use the ink colour, and no lobe,
   lane or tile is yellow, so nothing competes with it.
2. **A page says what it is.** Every page has one plain sentence under its title; memory, handoff
   notes and token use also show in three short parts how they work.
3. **Often used in sight, the rest on demand.** A long list shows its status tabs and a search box.
   Other filters open behind one button and show as chips once they are on.
4. **A page at a time.** Lists come from the database in pages of 25, 50, 100 or 200.
5. **No invented progress.** Evidence usually arrives at the end, so a percentage would sit at 0
   and jump to 100. Cards show one mark per acceptance criterion and the last step; the task page
   shows the stages a task really went through, with who and when.
6. **Tint steps, not boxes.** Tinted ground, white cards, hairlines inside a card; never a card in a
   card. Board lanes are one flat tint of their status.
7. **No scripts, and no page loads anything from the network.** Every interaction is a link, a form, `<details>` or
   a checkbox. The CSP forbids inline styles, so sizes that depend on data come from classes
   (`w0..w100`, `h0..h100`) or SVG attributes.

## Tokens

The values are at the top of `packages/web/src/style.ts` (`LIGHT` and `DARK`); this is what they are for.

| Token | Use |
|---|---|
| `--night`, `--console`, `--plate` | page openings, rail, menu plate; each ends in a solid colour, so text stays readable without the gradient |
| `--stage` | the light behind the page, over `--canvas` |
| `--h-<kind>` | a kind of record: its lobe, its menu icon, its legend; on dark ground only |
| `--on-night`, `--on-night-2`, `--block-ink` | text on the dark plates and on the filled tiles |
| `--canvas`, `--panel`, `--lane`, `--sunken` | page, cards, quiet areas, code and inputs |
| `--ink`, `--ink-2`, `--muted`, `--faint` | text levels, all at least 4.5:1 on their ground |
| `--line`, `--line-strong` | hairlines, control borders |
| `--signal` and `--signal-*` | waits for the person |
| `--ok`, `--bad`, `--info` | states, always next to a word |
| `--s-<status>`, `--l-<status>` | a task status: its mark and its lane |
| `--c1`, `--c2`, `--c3` | chart series, in this order; checked for colour-blind readers in both themes |
| `--c4` … `--c8` | parts of a whole, always with a legend that names them |

**Color choice.** The stylesheet is written in pine. The six other colors of Settings are made from it
(`colors.ts`): write a green of the material in the stylesheet and it follows; a color that means
something belongs in a `--h-`, `--ok`, `--s-`, `--l-` or `--c1` token or in a `.tile` rule, which stay.

**Type.** Be Vietnam Pro 400 / 500 / 600 / 700, bundled as WOFF2 subsets (SIL OFL 1.1) and served at
`/fonts/<weight>.woff2`. Sizes: 12 (axis, counts), 13 (secondary), 14 (body), 15-16 (titles in
lists), 18-20 (sections), 34 and more (page titles, tile numbers), up to 64 (the overview's sentence). Nothing under 12 px, sentence case, tabular figures.

**Shape.** Radius 6 (tags), 10 (controls), 14 (task cards), 20 (cards and lanes), 26 (console and openings). Spacing steps
2 4 6 8 12 16 20 24 32 48. The page uses up to 2240 px of a wide window.

**Time.** Within 24 hours as how long ago ("10 minutes ago"), after that as date and time; the full time is
always in the tooltip (`time()` in `shell.ts`).

## Components

| Part | Where |
|---|---|
| Frame, menu, dialogs, `time()`, avatars | `shell.ts` |
| Status tabs, search, filter panel, chips, pager | `lists.ts` |
| Column chart, ranked bars, split bar, ring, activity map | `charts.ts` |
| Tables and record pages, questions, notes, journal | `records.ts` |
| Token use, health, settings | `savings.ts`, `health.ts`, `settings.ts` |
| Overview, approvals, phases, board, tasks | `pages.ts` |
| The brain: its model, its view, its style | `brain.ts` |
| The other colors of the stylesheet | `colors.ts` |

- **Charts** are drawn on the server with `d3-shape` and `d3-array`. Bars are at most 24 px wide with
  rounded ends, the grid is a hairline, two or more series have a legend, and each day shows its
  values on hover and on keyboard focus. The numbers are always on the page as text too.
- **Record tables** make the whole row the link of its title. On a phone the columns marked `opt` go away.
- **Approvals** have one switch that folds or opens the texts of all requests. While they are folded
  there is no "approve all".
- **The opening of the overview** is one sentence on what agents did since this browser's last visit,
  the one thing to do next, and the brain with its legend. Further down, the activity map of the last six months; each day opens the journal of that day.
- **How tokens are measured** is acted out in three scenes that play once. The "Play again" checkbox
  switches between two names of the same animation, which restarts it without a script.
- **The brain is flat SVG slices** stacked with CSS 3D transforms, drawn on the server and the same
  for the same records. It sways slowly and is hidden from screen readers; the legend says the same.
- **Questions are answered in a deck**: one card in the middle of the screen over the blurred page,
  the cards still to come under it, arrows at its sides, "Save and next" in yellow and "Skip" next to
  it. The overview, the list and a question's page only link to it. Every way out of a card is a button
  of its form, so half an answer is kept. The cards move with plain CSS animations, because the
  browser's page transition takes no clicks while it runs.
- **An answered question** reads as a thread, and under the answer stands who has read it. Opened right
  after sending, the page looks a few times by itself.
- **Motion** is the brain's sway, the token scenes, the cards of the deck, and the change from page to page (view
  transitions: the lit key slides to its new place, the opening changes over). Everything else only
  answers the pointer. All of it is off with `prefers-reduced-motion`.
- **Contrast** is measured against the pixels behind the text, since text stands on gradients: at
  least 4.5:1 in both themes, on wide and phone screens.
