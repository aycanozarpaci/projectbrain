# ProjectBrain

[![npm version](https://img.shields.io/npm/v/%40canozkanozarpaci%2Fprojectbrain?logo=npm)](https://www.npmjs.com/package/@canozkanozarpaci/projectbrain)
[![CI](https://github.com/aycanozarpaci/projectbrain/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/aycanozarpaci/projectbrain/actions/workflows/ci.yml)
[![Node.js version](https://img.shields.io/node/v/%40canozkanozarpaci%2Fprojectbrain?logo=nodedotjs&logoColor=white)](https://www.npmjs.com/package/@canozkanozarpaci/projectbrain)
[![License](https://img.shields.io/npm/l/%40canozkanozarpaci%2Fprojectbrain)](LICENSE)

**Shared, local project memory for AI coding agents.** ProjectBrain keeps what your agents need to know about a repository (its rules, decisions, tasks, open questions and handoff notes) in one place on your machine. Claude Code, Codex, Gemini CLI and other MCP clients read it at the start of every session and write back what they did. Nothing they propose takes effect until you approve it.

**[See the project page](https://aycanozarpaci.github.io/projectbrain/)** for a short tour, with a sample proposal you can approve yourself.

Built with [Claude Code](https://claude.com/product/claude-code).

![The ProjectBrain dashboard: what waits for you, the work in progress and the agents on it](docs/screenshots/overview.png)

[Install](#install) · [Quick start](#quick-start) · [Who is it for, and what does it do?](#who-is-it-for-and-what-does-it-do) · [What you can count on](#what-you-can-count-on) · [How it works](#how-it-works) · [The dashboard](#the-dashboard) · [Command guide](#command-guide) · [Safety and privacy](#safety-and-privacy) · [Development](#development) · [License](#license)

## Install
You need **Node.js 24 or later** on Windows, macOS or Linux (x64 or arm64). The SQLite driver ships prebuilt binaries for these platforms, so nothing is compiled during install.

```sh
npm install -g @canozkanozarpaci/projectbrain
cd path/to/your/project
projectbrain setup
```
That is all. `setup` scans the project, finds the coding agents on your computer, says what it will change, asks once and connects them. The package is published under a scope; the command it installs is `projectbrain`.

If the terminal does not find `projectbrain` afterwards, open a new terminal window. If that does not help, npm's folder for commands is missing from your `PATH`: `npm prefix -g` prints it (on macOS and Linux, the commands are in `bin` inside it). The Node.js installer normally adds it. On Windows it can also get lost when `PATH` has grown too long; removing repeated entries helps.

To try it without installing, run any command through npx, for example `npx @canozkanozarpaci/projectbrain init`. Connecting agents needs the global install: agents start ProjectBrain from a fixed path, and npx runs it from a temporary cache that npm may clear. `projectbrain setup` and `projectbrain agents install` refuse to run from npx for that reason.

## Quick start
```sh
cd path/to/your/project
projectbrain setup     # scan the project, connect your agents, offer to open the dashboard
```

1. **The scan** reads a few well-known files (package manifests, README, CI files) to learn the stack. It never runs project code and never opens `.env` files or keys. See [What discovery reads](#what-discovery-reads-and-what-it-never-reads).
2. **Connecting** registers the ProjectBrain tools with Claude Code, Codex and Gemini CLI, for this project only, and adds a Claude Code hook that hands every new session the mandatory rules and the active task. Nothing changes before you agree, and your `CLAUDE.md`, `AGENTS.md` and `GEMINI.md` stay untouched. Then open a new agent session: one that is already open does not see ProjectBrain yet.
3. **Work with your agent as usual.** You do not type tasks in: in an empty project the agent is told to look for the open work and add it at the start of its first session, and to keep its tasks up to date from then on. It calls `pb_get_context` before a task, creates and moves tasks, records evidence, asks you questions and leaves handoff notes.
4. **Review what waits for you**, either in the dashboard or in a terminal:
   ```sh
   projectbrain review      # goes through each proposal: approve, reject or skip, then confirm once with a typed code
   ```

## Who is it for, and what does it do?

| | |
|---|---|
| **Who** is it for? | People who build software with AI coding agents: alone or with several agents, on one repository or on many. You do not have to write code to use it; the dashboard shows and asks everything in plain words. |
| **What** does it do? | It keeps a project's memory: rules, decisions with their reasons, tasks and phases with proof, questions and answers, facts about the code, and notes from one session to the next. |
| **When** does it work? | When an agent starts a session, picks up or finishes a task, needs an answer from you or wants to change a rule. You look at it when something waits for you. |
| **Where** does it live? | On your computer: one database file in each repository and a dashboard in your browser. No account, no cloud. |
| **Why** use it? | Agents forget everything between sessions and know nothing of each other. Without a shared memory you explain the same things again, and nobody can say later who decided what, or why. |
| **How** does it work? | Agents read and write through MCP. What they propose waits until you approve it, and every step goes into a journal. |

What that means for you:

| If you … | ProjectBrain … |
|---|---|
| **switch between Claude Code, Codex and Gemini CLI** | gives all of them the same rules, decisions and open work, so the next one goes on where the last one stopped |
| **build alone, with agents doing most of the coding** | remembers what was decided and why, and shows in one sentence what happened since you last looked |
| **do not write the code yourself** | asks you questions you can answer in the dashboard, and shows the evidence behind a task that is called done |
| **care about quality** | does not let a task finish without evidence for each criterion, and can require your review |
| **join or return to a project** | has the reasons next to the decisions, and marks facts whose source file has changed |
| **run several repositories** | shows all of them in one dashboard and can share the decisions of one with another |
| **already have a plan in documents** | takes over phases, tasks and decisions as one package that you approve |

It is not the right tool for a team that needs a shared server: every person has their own memory on their own computer. It also does not write code or run agents for you.

## What you can count on
- **One memory for every agent and session.** Switch from Claude Code to Codex, or start a fresh session tomorrow, and the agent starts with the same rules, decisions and notes instead of rediscovering the repository.
- **You stay in charge.** Agents can read everything and propose anything. Rules, decisions, memory, imported plans and reviews become active only when a person approves them in a terminal or in a browser session started from one. No agent tool can approve anything.
- **Work you can check.** Tasks have acceptance criteria, evidence, dependencies and an optional human review before they count as done.
- **Local-first.** One SQLite file per repository. No account, no cloud, no telemetry. ProjectBrain calls no LLM, and nothing about you or your projects leaves your machine. The only thing it can ask the internet is whether a newer version is out, and only if you say yes to that.

It is not a coding agent. It is the notebook your agents share, with you as the editor.

## How it works
```
 agent (Claude Code, Codex, Gemini CLI …)                you
        │  MCP tools: read context, propose, report        │  terminal or dashboard
        ▼                                                   ▼
 ┌────────────────────────── ProjectBrain ──────────────────────────┐
 │ rules · decisions · memory · tasks · phases · questions · notes   │
 │ proposals wait as approval requests until a person decides        │
 │ every change goes into a hash-chained event journal               │
 └──────────────── .projectbrain/brain.db in your repo ─────────────┘
```

- **Context.** `pb_get_context` returns, within a token budget (4,000 by default): the active mandatory rules and the task with its acceptance criteria, then blockers, handoff notes, decisions, advisory rules, linked projects, open questions, memory and a stack summary, as space allows. It says what it left out and which entries are stale. Proposals that wait for approval are never shown as context.
- **Provenance and freshness.** Every entry records where it came from. When a source file changes, `projectbrain status` marks the entries that depend on it as stale ("needs re-checking", not "false").
- **Approvals.** A proposal becomes an approval request (`A-1`, `A-2` …). Only a person decides it: in an interactive terminal, after typing the code the command shows, or in the dashboard when you started `projectbrain ui` from your own terminal. An approval covers exactly what you were shown: if the request changes before you confirm, nothing is approved and you see it again. Lines that start with `│` hold text an agent wrote; everything else on the screen is from ProjectBrain. A rejected proposal stays rejected.
- **Tasks.** A task moves through `backlog`, `ready`, `in_progress`, `blocked`, `in_review` and `done`. It can be finished only when every acceptance criterion has evidence, its dependencies are done and no blocking question is open. Tasks that require review reach `done` only through a person's approval.

## The dashboard
`projectbrain ui` serves a dashboard for every project on this machine at `http://127.0.0.1:7999`. It is server-rendered HTML with a strict Content-Security-Policy and nothing loaded from the internet. Pages run no scripts, except for one small script of ProjectBrain's own while you have **Live** on, and never on a page where you decide something. It listens only on your own computer. Started from your terminal, it opens your browser already signed in, so you can approve, reject and answer questions there; started any other way, or with `--read-only`, it only shows.

| | |
|---|---|
| ![Task board with lanes per status and the agent working on each card](docs/screenshots/board.png) | ![A task with its acceptance criteria, evidence and handoff notes](docs/screenshots/task.png) |
| **Tasks.** One lane per status. Each card shows its phase, which acceptance criteria have evidence and which agent is on it, with a live "Working now" marker. | **Task page.** Criteria with the evidence that covers them, the agent's handoff notes and whether the task is ready to finish. |
| ![Approvals waiting for a person, and the history of decided ones](docs/screenshots/review.png) | ![Token use: what ProjectBrain gave agents and the files it saved them from opening](docs/screenshots/token-use.png) |
| **Approvals.** Decisions, rules, reviews and imported plans proposed by agents, waiting for you, with the history of what was decided. | **Token use.** What ProjectBrain put into agent sessions, and an estimate of the files it saved them from opening. |
| ![A question from an agent as a card with a box to answer it, the next cards under it](docs/screenshots/questions.png) | ![The overview in the dark theme](docs/screenshots/overview-dark.png) |
| **Questions.** What an agent could not decide without you, one card at a time: answer, save, next, or skip it for now. | **Dark theme.** The same dashboard, following your system or your choice. |

The dashboard comes in light and dark themes, in seven colors and in ten languages: English, Turkish, Spanish, Brazilian Portuguese, German, French, Russian, Simplified Chinese, Japanese and Korean. It follows your browser's language until you choose one under Settings, or for every browser with `projectbrain config set language de`; `theme dark` and `color petrol` work the same way. The terminal speaks English and Turkish. The eight newer languages were translated with AI and not yet checked by native speakers; corrections are welcome in [`packages/web/src/i18n/`](packages/web/src/i18n/).

**The brain** on the overview is drawn from the project's own records: one light is one decision, rule, task, memory entry or note, each kind in its own part, and what waits for you is the yellow stem. A new project starts dark and fills up as agents work.

**Answering an agent.** Open questions come as a deck of cards: write your answer and save, and the next card is there. Skip what you cannot answer yet, or go back and forth with the arrows; what you typed stays on its card until you send it or the dashboard stops. An agent that waits for it (`pb_question` with `wait`) gets it at once; any other agent gets it with its next ProjectBrain call, and the page shows who has read it. ProjectBrain cannot wake an agent session that is idle.

With the **Live** button on, a page updates itself the moment an agent changes something. Only what changed is replaced, so the page stays where you are reading; new cards gather on the board in front of you. It waits while you decide or answer something.

**A name and an icon for each project.** Projects start with their folder name and its first letter. The pencil next to the name changes what the dashboard shows. For the icon, "Icon from your agent" on the overview gives you a ready message: send it to Claude or Codex, and it draws an icon that fits the project and saves it as `.projectbrain/icon.svg`. The icon then appears in the bar on the left.

![The dashboard in six more colors: emerald, forest, petrol, midnight blue, plum and graphite](docs/screenshots/colors.png)

## Command guide
Every command works in the current repository; `-p <project>` runs it against another registered project from anywhere. Most commands accept `--json`. `--as <actor>` records who acted (default `cli:user`).

References look like `T-1` (task), `P-1` (phase), `Q-1` (question), `D-1` (decision), `R-1` (rule), `M-1` (memory entry), `H-1` (handoff note), `I-1` (import) and `A-1` (approval request).

### Setup and status
```sh
projectbrain setup             # set up a project step by step: scan, connect agents, open the dashboard
projectbrain init              # only the scan: create or refresh .projectbrain/brain.db (safe to run again)
projectbrain status            # re-check sources, mark changed facts as stale, show the summary
projectbrain doctor            # check the database, journal chain, approvals, tasks and sources
projectbrain export --format markdown --out brain.md   # a readable snapshot; --events adds the full journal (JSON)
```

### Proposals and review
Anyone, you or an agent with a shell, can propose. Only a person can approve.
```sh
projectbrain decisions propose --title "Use SQLite" --decision "Store data in a local file"
projectbrain rules propose "Never edit applied migrations" --scope migrations
projectbrain memory propose --kind fact --summary "Auth uses GitHub OAuth" --source src/auth.ts

projectbrain review                  # walk through everything that waits for you
projectbrain review list             # just the list
projectbrain review approve A-1 A-3  # one typed code for both
projectbrain review reject A-2 --reason "not now"
projectbrain archive R-3 --reason "no longer applies"
```
`review`, `review approve`, `review reject` and `archive` change something only in an interactive terminal, and only after you type the code they display. Piped input, scripts and flags cannot skip this. A decision proposed with `--supersedes D-n` replaces the old one when it is approved. A memory entry proposed with `--source` is linked to that file's hash, so `status` marks it stale when the file changes.

### Tasks, phases and questions
```sh
projectbrain tasks add "Build login" --criteria "tests pass" "docs updated" --ready --phase P-1 --depends-on T-1
projectbrain tasks move T-2 in_progress
projectbrain tasks evidence T-2 --kind test --summary "pnpm test: 42 passed" --criteria 1
projectbrain tasks show T-2           # criteria with their evidence, and what blocks finishing
projectbrain tasks move T-2 in_review # files a review request for a person
projectbrain next                     # in progress, in review, ready, waiting, blocked
projectbrain phases add "MVP" --review           # phases are changed only by a person at a terminal
projectbrain questions add "Which OAuth provider?" --blocking --task T-2
projectbrain questions answer Q-1 "GitHub"
```
- **Dependencies:** a task cannot start until every task it depends on is done. A dependency that would create a cycle is refused.
- **Completion gate:** a task reaches `in_review` or `done` only when it has acceptance criteria, every criterion has evidence from the current round, its dependencies are done and no blocking question on it is open.
- **Evidence** is an attestation: ProjectBrain records it but never runs anything to check it. Changing the criteria, reopening a task or getting it back from review starts a new round.
- **Review:** a task requires a person's review when it was created with `--review`, belongs to a phase that requires review, or was marked later. Every move to `in_review` puts a review request in your queue. Only a person can remove the requirement (`tasks waive-review`).
- **Version checks:** with `--expected-version`, a move or edit fails if someone else changed the task after you read it.

### Context, search and handoff notes
```sh
projectbrain context --task T-1 --max-tokens 4000   # exactly what pb_get_context returns to an agent
projectbrain context --brief                        # the short session-start summary
projectbrain search "oauth callback"                # memory, decisions, rules, tasks, questions, notes
projectbrain handoff add "Callback route half done; tests missing" --task T-1
projectbrain handoff                                # recent notes
```

### Bringing in an existing plan
If a project already keeps its phases, decisions and questions in files (for example a `docs/` folder with one file per phase), ask your agent to read them and propose them as one import package:

> Read docs/phases and the decision log, write a ProjectBrain import package to .projectbrain/imports/plan.json and propose it with pb_request_approval (type import).

```sh
projectbrain imports                  # packages and their status
projectbrain imports show I-1         # phases with their state, tasks, decisions, questions
projectbrain review                   # approve or reject the whole package
```
ProjectBrain does not interpret your documents; the agent does, and you review the result. Nothing is written until you approve, and importing again updates items with the same keys instead of duplicating them. Afterwards the agent reports each phase it starts, finishes or adds with `pb_request_approval` (type `phase`), and a new phase file next to the imported ones (such as `docs/phases/P7-....md`) is pointed out until it is reported.

### Connecting agents
```sh
projectbrain setup                                     # everything at once; safe to run again
projectbrain agents install --claude --codex --hook    # one step only: full diff, confirm, write (--dry-run previews, --yes skips the prompt)
projectbrain agents install --claude --codex --hook --no-instructions   # leave CLAUDE.md / AGENTS.md / GEMINI.md alone
projectbrain agents doctor                             # does Claude Code load the server here? Offers to fix it
projectbrain agents uninstall --claude --codex         # remove exactly what install added
projectbrain agents register                           # print the registrations, to do it by hand
```
- **Claude Code:** ProjectBrain runs Claude Code's own `claude mcp add --scope local` for you. Claude Code keeps the server per exact folder path, and on Windows `d:\repo` and `D:\repo` count as two projects, so both are registered. Only when Claude Code's program is not found do you get the command to run yourself.
- **Codex:** the server goes to `[mcp_servers.projectbrain]` in `<repo>/.codex/config.toml`, between marker comments. Codex reads that file only for projects you trust.
- **Gemini CLI:** the server goes to `mcpServers.projectbrain` in `<repo>/.gemini/settings.json`. Gemini CLI reads that file only for folders you trust.

The Codex and Gemini files hold paths on your machine, so keep them out of git if others use the repository.

**Starting over:** when a project already has records, `setup` asks whether to continue with them or to start empty. Starting over moves the old database to `.projectbrain/backup-<date>/` and deletes nothing. To go back, close the dashboard and the agent sessions, copy that `brain.db` over the new one in `.projectbrain/` and accept it with `projectbrain projects add`.

Each repository gets its own server registration, so an agent sees only the project it works in; a call for another project is refused with `PROJECT_MISMATCH`. The server has seven tools: `pb_get_context`, `pb_get_status`, `pb_task`, `pb_memory`, `pb_decision`, `pb_question` and `pb_request_approval`. None of them can approve, reject or archive anything, and the MCP package cannot import the code that does.

**Updating:** after `npm install -g @canozkanozarpaci/projectbrain` again, an open dashboard shows "A newer ProjectBrain was installed", and an agent's MCP server asks you to restart the session (in Claude Code, `/mcp` reconnects it). CLI commands and the hook use the new code right away.

**Hearing about new versions:** the dashboard asks you once whether it may look for them. If you say yes, it asks the npm registry for ProjectBrain's newest version number, at most once a day, and shows the update command when there is a newer one. The request carries nothing about your projects; npm sees your IP address, as with any install. Nothing is downloaded or installed by itself. Change it under Settings, This dashboard, or with `projectbrain config set updates on` (or `off`).

### Several projects
```sh
projectbrain projects                     # every project on this machine, with what waits for you
projectbrain projects add ../other-repo   # register an existing project (init does it too)
projectbrain projects rename other-repo "My shop"   # the name the dashboard shows
projectbrain projects forget other-repo   # remove the entry; the project's database is untouched
projectbrain links add other-repo         # agents here also see other-repo's active decisions and rules
```
Each repository keeps its own database. The registry, `~/.projectbrain/projects.json`, lists only uid, name and path; `PROJECTBRAIN_HOME` moves it elsewhere. A database that was not created on your computer (for example one that came with a clone or a template, or in a folder you moved) is not opened until you accept it: `projectbrain init` or `projectbrain projects add` shows its rules, decisions and every other text agents could get, down to names and file paths, and asks for a typed code, once. A database that git tracks has to be taken out of git first (`git rm --cached ".projectbrain/brain.db*"`), because a pull could change it. Damaged files, or files with triggers, views or other additions, cannot be accepted. Links are read-only: nothing is written to the linked project, and agents cannot add or remove links.

### Language and look
```sh
projectbrain config set language tr   # dashboard: en | tr | es | pt | de | fr | ru | zh | ja | ko; terminal: en | tr
projectbrain config set theme dark    # dashboard theme: auto | light | dark
projectbrain config set color petrol  # dashboard color: pine | emerald | forest | petrol | midnight | plum | graphite
projectbrain config set updates on    # tell me in the dashboard about new versions: on | off
projectbrain language tr              # record language for this project: any code, such as tr, de, pt-BR
```
The **interface language** is personal. The **record language** belongs to the project: agents are told to write their rules, decisions, questions, task titles and notes in it. `--json` output and the text agents receive stay in English so scripts and agents can rely on them.

### Token use
The dashboard shows two numbers that are not netted against each other. Both are estimates: about 4 characters per token, not what your model provider counts.
- **Given:** the text ProjectBrain put into agent sessions: each context, each session-start text and the answers of all other tools. This is its cost. The definitions of the MCP tools come on top, about 3,100 tokens in a session whose client loads them all; they are shown separately, not added.
- **Estimated saving:** files the agent probably did not have to open, because the context carried what they are usually opened for, such as a package manifest whose frameworks and scripts were in it. Nobody can know whether the agent would have opened them, so this is not a measurement. A file counts once per agent session and again only after its content changed, at most 32 KB, minus the lines that stood in for it. Files whose facts are stale do not count.

Memory, rules, decisions, tasks and notes are not counted as savings. Keeping them across sessions is ProjectBrain's main use, but what that saves cannot be counted without guessing. Numbers recorded with earlier, more generous rules stay in the database but are left out of the totals.

### Exit codes
`0` success, `1` error, `2` not initialized, `3` refused (no interactive terminal or wrong code), `4` version conflict, `5` `doctor` found errors.

## Safety and privacy

### What discovery reads, and what it never reads
Discovery opens only files a detector asks for by name:
- Node: `package.json`, `tsconfig.json`, `.nvmrc`, `.node-version`, and lockfiles (presence only)
- PHP: `composer.json`, `composer.lock` (presence only)
- Dart/Flutter: `pubspec.yaml`
- Python: `pyproject.toml`, `requirements.txt` (package names only)
- Docker: `Dockerfile*`, `compose*.yml` (base images and service names only)
- Docs: `README*`, plus `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` as untrusted observations (title and hash only; never imported as rules)
- CI: `.github/workflows/*.yml`
- Git: `.git/HEAD` only

It never:
- runs project code, scripts or package managers;
- opens `.env*`, `.envrc`, keys and certificates (`*.pem`, `*.key`, `id_rsa*` …), `.npmrc`, `.yarnrc*`, `.pypirc`, `.netrc`, `.pgpass`, `.my.cnf`, `.s3cfg`, `.vault-token`, `.dockercfg`, `.git-credentials`, `auth.json`, `credentials*`, anything with `secret` in its name, Terraform variables and state, or `.ssh/`, `.aws/`, `.gnupg/`;
- reads anything in `.git` but `HEAD`, because remote URLs in its config can hold tokens;
- stores an address given where a version belongs: it is written down as `git`, `url` or `local`;
- follows symbolic links, or enters `node_modules`, `vendor`, build output or anything your `.gitignore` excludes;
- reads files over 512 KB or goes more than 4 directory levels deep (`--max-depth` changes the depth).

`init` lists the files it skipped and why, including files and folders the system does not let it read; those never stop the scan.

### Where data lives
`.projectbrain/brain.db` in the repository root, with its own `.gitignore` so it is never committed. Before a new version of ProjectBrain changes the database, it keeps one copy of it as `.projectbrain/brain.before-upgrade.db`; an older version refuses a database that a newer one has changed. Outside repositories, ProjectBrain writes only the project registry, your settings, the record of which databases are yours and, if you allowed it, the newest version number, all in `~/.projectbrain/`. `setup` and `agents install` / `uninstall` / `doctor` change agent configuration only after you agree; for Claude Code that is its own settings file, changed by its own command.

### Security model in short
ProjectBrain keeps agents from approving their own proposals through MCP, and shows you what you approve: you approve with a typed code in a terminal, or in the dashboard you opened from one, and the approval holds only for the text you saw. Databases from somewhere else are not used until you accept them.

It is not a security product for your computer. It does not protect against programs that can already write to your files or use your terminal, and it does not replace the permission settings of Claude Code, Codex or other agents. The hash-chained journal (`doctor`) helps to find accidental and naive edits, not a determined forger. Task evidence and agent identity are self-reported. Details: "Threat model" in [PROJECT_SPEC.md](PROJECT_SPEC.md).

## Development
Requirements: Node.js 24+, pnpm 11 (`corepack enable` installs the version pinned in `package.json`).
```sh
pnpm install
pnpm build          # tsc -b for every package
pnpm test           # build, then the Vitest suite
pnpm typecheck      # also type-checks the tests
node apps/cli/dist/bin.js --help

pnpm pack:cli       # build release/canozkanozarpaci-projectbrain-<version>.tgz: one package, internal packages bundled
pnpm smoke:pack     # install that tarball in an empty folder and run init, context, doctor and the MCP server
```
CI runs the tests on Linux, Windows and macOS and the package check on Linux and Windows.

```
packages/shared   Zod input/output schemas, enums, errors, references
packages/db       Drizzle schema, migrations, connection, event journal
packages/core     discovery, freshness, proposals, tasks, phases, gates, context, search, doctor, export;
                  core/trusted holds the human-only actions
packages/mcp      stdio MCP server (7 tools) with the project guard; cannot import core/trusted
packages/web      local dashboard (node:http, server-rendered HTML); cannot import db or core/trusted
apps/cli          Commander CLI; also hosts the MCP server and the dashboard
scripts/          pack-cli.mjs (builds the npm package), smoke-pack.mjs (installs and runs it)
docs/             the project page (GitHub Pages): plain HTML, CSS and JavaScript, nothing to build
docs/screenshots  images used in this README
```
Dependency direction: `shared <- db <- core <- (cli | mcp | web)`. A test enforces it, and also that nothing starts a process except the CLI opening the dashboard's own loopback URL. The product contract is [PROJECT_SPEC.md](PROJECT_SPEC.md); the dashboard's design language is [DESIGN.md](DESIGN.md). Contributors using coding agents: see [AGENTS.md](AGENTS.md).

## License
Copyright 2026 Can Özkan Özarpacı. Licensed under the [Apache License, Version 2.0](LICENSE); see also [NOTICE](NOTICE). Every runtime dependency is under a permissive license (Apache-2.0, MIT, ISC or BSD-3-Clause).
