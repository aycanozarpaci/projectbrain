# ProjectBrain — Product & Technical Specification v1.0

## Vision
A local-first, open-source project memory and execution coordination layer for AI coding agents (Codex, Claude Code, Gemini CLI). It is not a coding agent or hosted LLM. It exposes structured project context and tracks work, decisions, rules, unresolved questions and evidence across sessions and tools.

Differentiator: approval-based decisions and rules with source provenance and freshness, shared by every agent that works on the same repository. Plain memory files and agent-specific task lists already exist; ProjectBrain is worth using only where it adds trust (who approved this, which source backs it, is it still current).

## Product principles
- Hybrid, approval-based memory: deterministic discovery may capture source-backed facts; architecture decisions, critical rules and phase restructuring require human approval.
- Proactive advisory: suggest next tasks, detect blockers and conflicts. Do not claim to prevent an agent's actions outside ProjectBrain.
- Local-first, no cloud account or LLM API key required.
- Source provenance and freshness for each memory entry; distinguish observations, verified facts, decisions and assumptions.
- No secret collection. Never execute discovered repository scripts as part of discovery.
- Agent-agnostic MCP over stdio plus CLI, sharing the same core service.
- Context selection favors relevant, verified and approved information. Never silently omit mandatory rules due to token budget.
- Be honest about guarantees: say what is enforced, what is only detected and what is self-reported (see Threat model).
- Global product: everything in the repository and the product (code, docs, CLI, dashboard, messages) is in English. UI translations are the only exception; they live in the translation catalogs, keyed by the English source text. Project records are data, not repository text: they follow each project's record language (v1.0).

## Technology
Node.js current LTS (24.x at the time of writing), TypeScript, pnpm workspaces, Commander CLI, @modelcontextprotocol/sdk, SQLite, Drizzle ORM, Zod, Vitest. The local dashboard uses only Node's built-in HTTP server and server-rendered HTML.

SQLite driver: `better-sqlite3` (in `packages/db`), used through Drizzle ORM's better-sqlite3 adapter and migrator; search uses SQLite FTS5.

## Repository layout
- apps/cli: CLI entry and human approval UI
- packages/core: domain logic, discovery, memory, task engine, validation, context selection
- packages/db: schema, migrations and repositories
- packages/mcp: stdio MCP server and tool adapters
- packages/shared: domain types and Zod schemas
- packages/web: the local dashboard (read-only, except approvals and answers by a person signed in from an interactive terminal)
- tests and fixtures: unit/integration/end-to-end tests

Dependency direction: `shared <- db <- core <- (cli | mcp | web)`. Core must not import cli, mcp or web; mcp and web must not import db or `core/trusted`.

## Storage
- Scope: single user, single machine per repository in the MVP. Team sharing and sync are non-goals.
- Location: `<repo>/.projectbrain/brain.db`. `init` creates `.projectbrain/` with its own `.gitignore` that ignores the database files, so the repository's root `.gitignore` is never modified. Before pending migrations change an existing database, one copy of it is written to `.projectbrain/brain.before-upgrade.db` (it replaces the copy of the upgrade before). A database with later migrations than this version knows is refused with `DATABASE_NEWER`.
- SQLite is the source of truth in the MVP. `export` produces a readable, diffable snapshot (JSON or Markdown) for backup and review; it is not a sync mechanism.
- Concurrency: several MCP processes and the CLI may open the database at once. Use WAL mode, a busy timeout, short transactions and optimistic versioning on mutable rows. Locking between writers, recovery after a crash and moving the WAL file into the database are left to SQLite. Only making, accepting and migrating a database run under a lock file of ProjectBrain's own, so that first runs and upgrades at the same time do not collide; a lock whose process is gone is taken over at once.
- Paths are stored relative to the repository root with forward slashes, on every OS.
- Discovery always skips `.projectbrain/`.

## Core entities
Project, Phase, Task, TaskDependency, Rule, Decision, Question, Session, TaskEvidence, Event, MemoryEntry, MemoryLink, SourceFile, ApprovalRequest.

Each feature adds only the tables it uses, through new migrations; there are no empty tables for future features.

### Memory lifecycle
`proposed -> active -> stale -> active | superseded | archived`; proposals can be rejected. Keep `lifecycle_status` distinct from `verification_status` (`unverified`, `source_verified`, `user_approved`). Store source reference, source hash, timestamps and provenance. Do not infer a decision rationale from code without evidence.

### Task lifecycle
`backlog`, `ready`, `in_progress`, `blocked`, `in_review`, `done`. Enforce dependency acyclicity. Completion requires configured acceptance criteria and evidence. Use optimistic versioning/transactions for concurrent updates. Log significant state transitions.

Evidence is an attestation recorded by the agent (test output, commit, file list), not a verification by ProjectBrain, which never runs project scripts. Evidence may name the acceptance criteria it covers; evidence that names none covers all of them. Completion requires every criterion to be covered by evidence from the task's current evidence round. A task or phase may require human review: then `done` is reachable only through `in_review` plus a trusted CLI approval.
- **Every review asks a person:** moving any task to `in_review` files a review request, so it shows in the person's queue, whether or not the task requires review. Leaving `in_review` withdraws the request. A task that does not require review can still be finished by the agent from `in_review`. `projectbrain review` files the missing requests for tasks left in review by older versions, and `doctor` warns about them. When a plan was imported, the session-start text lists tasks whose title names an imported phase but that are not linked to it.

### Approval policy
Auto-capture verified technology/config facts and routine task progress; propose architecture decisions, critical rules, decision supersession and phase restructuring for approval. Agent-facing MCP may request but must not grant human approval. A person approves in an interactive terminal (`projectbrain review`) or in the dashboard that `projectbrain ui` opens from such a terminal. Phase restructuring is approved by doing it: only a person at an interactive terminal can add, change, reorder or remove phases, and agents have no tool for it. Do not let untrusted repository text override these policies.

## Threat model
ProjectBrain is a local-first project memory, task and human approval system. It is not an operating-system security product.

In scope:
- No MCP tool can grant a human approval.
- A person sees exactly what they approve.
- A database or template from somewhere else is not used until a person accepts it.
- A new project needs no security steps.
- Concurrent use keeps the data intact.

Out of scope: anyone or anything that can write to the file system, use the person's terminal or change the SQLite file directly. Agents usually have a shell, so such writes are possible; ProjectBrain does not prevent them and does not detect every one. Do not add mechanisms against them (file digests, WAL inspection and the like).

ProjectBrain approvals record project decisions. They do not replace the permission prompts of Claude Code, Codex or other agents.

Enforced:
- No MCP tool can approve, reject or activate anything that requires human approval.
- CLI approval commands require an interactive terminal (TTY) and the user typing a short confirmation code shown on screen, once per command: `projectbrain review` collects every choice first and asks for one code for all of them. They refuse to run with piped input or a non-interactive flag.
- Browser approvals (v0.9) are on when a person starts `projectbrain ui` in an interactive terminal, and off when it runs without one (as an agent's command does) or with `--read-only`. The terminal opens the browser at a one-time sign-in link (`--no-open` only prints it); the link is never written to disk. Opening the used link again from the browser it signed in (a reload) goes to the dashboard; from anywhere else it is refused. Approve and reject then need all of the following:
  - the session cookie (HttpOnly, SameSite=Strict);
  - a same-origin POST (checked through the Origin header);
  - a single-use form challenge bound to the session, the project and the requests the form showed;
  - for mandatory rules, a dialog that names the rules and asks once more. The server remembers which form was that dialog; no form field can claim it.
- There is no code to type in the browser: a code shown on the same page does not stop a program that can drive a browser, and only slowed the person down. What keeps agents out is that they have no approval tool, that `ui` started without a terminal is read-only, and that agent clients ask the person before running such commands.
- Such approvals are recorded with the channel `ui-session`. Every other human-only action stays CLI-only.
- Discovery never executes repository code and never reads excluded secret files.
- A database that was not made here is not used: a repository or a template can carry a `.projectbrain/brain.db` whose "approved" rules would reach agents as binding. Every way of opening a project (CLI, MCP server, session-start hook, dashboard, linked projects) refuses it with `FOREIGN_DATABASE` and leaves the file as it is. `packages/core/src/known-projects.ts` holds the rules:
  - **Known:** `init` created it in this folder on this computer, or a person accepted it. `~/.projectbrain/known/` keeps one small file per project folder with the project's uid, written once. The uid is compared before migrations run. A project registered with this uid and folder before these records existed is taken over at its first opening, without a question. An unreadable record vouches for nothing. A copied or moved folder asks once. `projects forget` keeps the records.
  - **Same project, other content:** once a folder is known, its database is not examined again. A restored backup or another copy of the same project opens without a question.
  - **Git:** when git tracks `.projectbrain` itself or any `brain.db*` in it, the database is refused until those files are out of the index, because a later pull could change it without a question. The index is read directly; no process is started. Compressed index forms (version 4, split index) are not read; there only the uid counts.
  - **Schema:** a database that is not known here must have exactly the schema ProjectBrain's own migrations make, up to the version it names, must pass `PRAGMA integrity_check`, and every value must have the type of its column. Triggers, views, computed columns, extra indexes and any other difference are refused and cannot be accepted: the content could then differ from what the person was shown.
  - **Accepting:** `projectbrain projects add` and `init` in an interactive terminal say what accepting means and show every text in the database that can reach an agent (rules, decisions, memory, notes, questions, phases, tasks, task evidence, linked projects, approval requests, import packages, and in a list of their own all other text columns of the schema, such as who proposed something and the file behind an entry; values that are only a date, a hash, a number or a known state are left out), read from a private copy, and ask for a typed code. The acceptance covers exactly the content shown: if the files change before the code is typed, nothing is accepted. It is asked once. The event journal and the token measurements are not shown: no MCP tool returns text from them.
  - **Interrupted `init`:** a database without any content is no one's; the next `init` goes on with it.
- **An approval stands for what was shown.** The screen computes a digest of the request it renders: the proposal, what it replaces and the state it depends on, such as the status of the tasks an import touches, the acceptance criteria it would finish them on, or the evidence and gate of a reviewed task. `approve` requires that digest and compares it in the transaction that writes. If anything differs, nothing is written (`APPROVAL_STALE`), the request stays pending, and the terminal or the dashboard shows it as it is now and asks again. This also holds inside a batch: approving one request can change the next one, which is then asked again. Rejecting is not bound this way, because it activates nothing.
- Approval screens show what is approved: the dashboard and `projectbrain review` print the full text of decisions, rules, memory entries (with kind, key and value), the evidence of a reviewed task with its details, and everything an import package writes, next to what it replaces or removes. A package too long for a list says how much is not shown and where all of it is (`/p/<uid>/approvals/<ref>`, `imports show`). Such a package cannot be approved unseen: in the dashboard list it can only be rejected or opened, "approve all" leaves it out and the server refuses a form that names it; the terminal asks for the approval only after it has printed the rest. This holds for every type of request in the terminal.
- **Text from agents is marked as such.** In the terminal's approval cards, in `review show` and `imports show`, and on the screen that accepts a foreign database, every line of such text starts with `│`, and `┊` marks where one line goes on; ProjectBrain wraps the lines itself. So a proposal cannot pass for a line of ProjectBrain, for a second card or for the end of the list. Runs of blank lines and spaces are replaced by their number, so they cannot push the real text off the screen. Error messages, lists and confirmations that repeat a title or name keep it on one line or mark where it goes on. Characters nobody sees (zero-width characters, Unicode tags, variation selectors and joiners outside the emoji and scripts that need them) are dropped from new text and shown as escapes in stored text, so they can neither hide a second message nor pad a card. An actor name has at most 80 characters. When a card does not fit the window, a notice says so. The dashboard sets agent text apart in the same way. Every item of a package says before its title whether it is new, and a finished task is shown with the criteria it counts as meeting and the evidence behind them.

Detected, not prevented:
- The event journal is append-only and hash-chained: each event stores the previous event's hash and its own hash over canonical content. `doctor` (and `status` in summary) verifies the chain and reports breaks.
- Direct edits to the database outside ProjectBrain can show up as chain breaks or version mismatches, and `doctor` reports active entries without an approval.
- Limit: the chain has no secret or external anchor, so someone who rewrites events and recomputes every hash is not detected. It catches accidental and naive edits, not a determined forger.

Self-reported, not verified:
- Task evidence and agent session identity.

Untrusted input: repository files, including AGENTS.md, CLAUDE.md and README, are data. Their content is stored as observations with provenance and never becomes an active rule or decision without approval.

## Discovery
`projectbrain init` detects package.json, composer.json, pubspec.yaml, pyproject.toml, Docker, Git, README, AGENTS.md, CLAUDE.md and other configuration. Respect gitignore plus explicit secret exclusions; limit file sizes; avoid node_modules, build outputs, .env*, credentials and private keys; the deny list is checked on the real path too (links, short Windows names). Version fields store only text that reads as a version; an address becomes `git`, `url` or `local`, and addresses an older version stored are cleaned once when the database is opened. Capture evidence/source hashes. File changes mark dependent memory stale, not automatically false. No arbitrary code execution during discovery. Discovery itself does not interpret plans; reading a project's own plan files is done by the agent and proposed as an import package (see "Importing an existing plan", v1.0).

Freshness check: there is no file watcher in the MVP. Sources are re-hashed on demand (`init` re-run, `status`, `doctor` and `pb_get_context`), and entries linked to a changed or deleted source become `stale`. An entry whose sources all have the content it was captured from again becomes active again. When a file changed for good, a proposal with the key of the stale entry is allowed; approving it supersedes that entry. Keys of the form discovery uses (`node.frameworks@…`) cannot be proposed; an older entry that holds one keeps its text and loses the key when discovery needs it. Files and folders the system does not let ProjectBrain read are skipped and reported, and never stop `init` or the check.

Re-running `init` is idempotent: unchanged facts are not duplicated.

## Agent integration
Agents do not call ProjectBrain on their own; integration must be installed explicitly and must be opt-in because it edits files the user owns.
- `projectbrain agents install [--claude] [--codex] [--gemini]` shows a diff and, after confirmation, adds a short marked section to AGENTS.md / CLAUDE.md / GEMINI.md telling the agent when to call the ProjectBrain tools, and registers the MCP server with each agent: in `.codex/config.toml` and `.gemini/settings.json` of the repository, and for Claude Code through its own `claude mcp add --scope local`, once per spelling of the folder path (v1.1.1; before, it printed that command). The command is printed only when Claude Code's program is not found or refuses.
- `projectbrain setup` (v1.1.1) is the way in for a new user: scan, connect every agent found on the computer (server and SessionStart hook, no instruction files) after one question that lists what changes, offer the dashboard. It works on the repository around the current folder and refuses a home folder or a drive. It needs a person at a terminal, or `--yes`. For a project with records it asks whether to continue or to start over; starting over needs the typed code, moves the database to `.projectbrain/backup-<date>/`, deletes nothing, and is refused while another process has the database open.
- ProjectBrain starts exactly two kinds of processes, both from the CLI, without a shell and after a person's action: the browser at its own loopback URL, and the installed Claude Code for `mcp add` / `mcp remove` of the server named `projectbrain`. Programs inside the repository are never considered.
- For Claude Code it can also add a SessionStart hook that runs `projectbrain context --brief`, so mandatory rules and the active task reach the session without the agent asking.
- Agents fill in and keep the records, people do not (v1.1.2): the hook text and the MCP server's instructions tell every session to keep its tasks up to date by itself. While a project has no task, decision, phase or approval request, they and `pb_get_context` also tell the agent to look for the open work in the repository and add it at the start of the session. This is text for the agent; ProjectBrain itself adds nothing and starts no agent, and rules and decisions still need a person's approval.
- `agents uninstall` removes exactly the marked sections and hooks it added.
- `init` itself never edits files outside `.projectbrain/`.
- Updates: a running dashboard or MCP server keeps the code it started with. Both compare the code on disk (the package's `build.json`, written by `pack:cli`; in a development checkout the newest build output) with what they started with, at most every 5 seconds. Once it differs, the dashboard shows a notice to restart it and the MCP server adds a note to every answer asking the person to restart the session or reconnect the server. `agents doctor` warns when the Codex block, the SessionStart hook or a Claude Code registration starts another ProjectBrain copy than the CLI the person runs, and offers the fix in a terminal, so one update reaches everything.

## CLI
`projectbrain setup`, `init`, `status`, `next`, `tasks`, `phases`, `questions`, `decisions`, `rules`, `memory`, `handoff`, `search`, `context`, `review`, `doctor`, `export`, `imports`, `links`, `language`, `projects`, `config`, `agents`, `ui` and `mcp` (the stdio server that agents start). Every command accepts `--json` for scripting (output in English, whatever the interface language), except `export`, which chooses its format with `--format json|markdown`, and `setup`, `ui`, `mcp`, `agents install`, `agents uninstall` and `agents register`.

## MCP tool contract
The tool count stays small: every tool definition costs context in every agent session, so related actions sit behind one tool with an `action` (or `type`) field. Every tool also accepts an optional `project` (see the project guard below).
- `pb_get_context(task_id?, max_tokens?, sections?)` — mandatory rules, the task with its acceptance criteria, open blockers, approved decisions, handoff notes, open questions and relevant memory, fitted to a token budget (default about 4000); reports truncation and missing mandatory content. Mandatory rules are never left out.
- `pb_get_status()` — project summary: detected stack, memory freshness, task counts, what to work on next, phases, open and blocking questions, pending approvals and whether the event journal is intact.
- `pb_task(action: create | start | update | submit_evidence | finish, task_id?, expected_version?, ...)` — `create` lets agents record work they discover (tasks need no approval); `update` changes status, fields, phase, dependencies or adds a note; `submit_evidence` records evidence while the task is in progress; `finish` checks the gates and moves the task to done, or to `in_review` with `review: true` or when the task requires review. Each call is one transaction: it is applied completely or not at all.
- `pb_memory(action: propose | search | check_stale, ...)` — propose a memory entry, full-text search over memory, decisions, rules, tasks, questions and handoff notes, or re-check sources and list stale entries.
- `pb_decision(action: propose | list, ...)` — propose a decision (optionally superseding one) or list decisions.
- `pb_question(action: open | answer | list | wait, ...)` — open a question (optionally blocking a task), answer one, list them, or wait up to 50 seconds for the person's answer to one. An agent cannot change an answer a person gave; to replace an agent's answer `expected_version` is required, and the journal keeps the replaced text.
- **Answers find their way to the agents:** an answer a person gave (in the dashboard or a terminal, in the last 14 days) is added to the next result of any tool, once for each agent and again if the person changes it, or ends a `wait` at once. The journal records it (`question.answer_read`), so the dashboard can say who read it. MCP cannot start a turn in an idle session: without a waiting agent the answer arrives with that agent's next ProjectBrain call. The context also lists recently answered questions, for sessions that start later.
- `pb_request_approval(type: rule | decision | memory | import | phase, ...)` — creates a pending request for a rule, decision, memory entry, import package or phase report; it can never resolve one.

Discovery is not an MCP tool; it runs through the CLI. Inputs are validated with Zod and failures are returned as structured errors with a code (for example `VERSION_CONFLICT`, `GATE_FAILED`, `PROJECT_MISMATCH`).

## Context engine
Start with deterministic ranking using task relations, file scope, tags and SQLite FTS5. No embeddings/vector DB in MVP. Prefer mandatory rules, task and acceptance criteria, open blockers, handoff notes, then approved decisions. Token budget is an estimate; report truncation and missing mandatory content.
- **Large plans:** blockers and handoff notes get budget before decisions, so hundreds of imported decisions cannot push them out. Decisions use at most half of the budget, so advisory rules, questions, memory and the stack line still get room. With a task, the decisions imported with that task's phase come first. Left-out decisions are counted in one line that says how to search them (`pb_memory` action "search", types ["decision"]).

## Build history
ProjectBrain was built in eight stages:
1. Discovery and storage: monorepo, database and migrations, safe repository discovery, source files and hashes, discovery facts with stale marking on source change, hash-chained event journal, `init` and `status`.
2. Memory, approval and task basics: memory lifecycle and provenance, proposals, CLI approval and rejection with TTY confirmation, tasks with lifecycle and optimistic versioning, questions and decisions.
3. MCP, context and agent integration: the stdio server with the tools above, context retrieval with FTS5, cross-agent handoff notes, `context` and `agents install/uninstall`.
4. Execution and validation: phases, task dependencies with cycle rejection, evidence and human-review gates, `doctor` with journal verification, `export`, end-to-end tests.
5. Multiple projects and the dashboard: project identity, a local project registry, `--project`, per-project agent registration with a server-side project guard, and the local dashboard (see v0.5).
6. Linked projects and browser approvals (see v0.6).
7. Token savings and a simpler dashboard (see v0.7).
8. Release readiness: `agents install --no-instructions` (connect agents without editing CLAUDE.md, AGENTS.md or GEMINI.md), a lock for the project registry, CI on Linux, Windows and macOS, and one npm package `projectbrain` with the workspace packages bundled.

## Acceptance tests
- Init on an existing TypeScript project detects stack without reading .env or running project scripts.
- Discovery creates source-backed records, and source changes mark them stale.
- Architecture proposal is not active until trusted user approval; rejection stays rejected.
- Approval commands refuse non-interactive input; no MCP tool can resolve an approval.
- A modified or deleted journal event is reported as a chain break.
- Two agent sessions can read the same active task, decision and unresolved question.
- Dependency cycles are rejected; task cannot be completed without required evidence.
- Concurrent stale writes are rejected rather than silently overwriting state.
- CLI and MCP share one source of truth.

## Multiple projects and the local dashboard (v0.5)
- One database per repository stays the rule. Each project gets a stable random id (`uid`) at init; existing databases receive one by migration.
- A local registry, `~/.projectbrain/projects.json` (`PROJECTBRAIN_HOME` overrides the folder), lists known projects: uid, name, root. `init` and `status` add or update the entry; `projects forget` removes it. It holds no project data, is validated when read and is never overwritten when invalid. It never leaves the machine.
- `projectbrain -p, --project <name|uid|path>` runs any command against a registered project from any directory. An ambiguous name is refused with the candidates.
- Agent registration is per project, so an agent sees only the project it works in: Claude Code with `--scope local`; Codex through the project's `.codex/config.toml` (Codex reads it only for trusted projects), written by `agents install --codex` after showing the diff, inside marked lines that `uninstall` removes. The server is named `projectbrain` everywhere. Global `codex mcp add` is no longer suggested.
- Project guard in the MCP server: its instructions name the project; every tool accepts an optional `project` (name or uid) and refuses a mismatch with `PROJECT_MISMATCH`; when the client reports workspace roots and none of them overlaps the project root, every tool refuses with `PROJECT_MISMATCH`. The managed instruction section tells agents the project name. Self-reported by the agent where it depends on the `project` argument; enforced where the client reports roots.
- Dashboard: `projectbrain ui` serves http://127.0.0.1:7999 (`--port`). Apart from approvals and answers to questions by a signed-in person (see above) it accepts only GET and HEAD and changes nothing; where a person must act otherwise, it shows the terminal command. It binds to loopback only, rejects requests whose Host header is not a loopback name (DNS rebinding), sends no CORS headers, uses a strict Content-Security-Policy with no scripts (one exception, see Live pages), escapes all text, and its pages load nothing from the internet. Opening a project may apply pending migrations, as any CLI command does; the dashboard does not run the freshness check. A page may refresh itself every 10 seconds when the person turns on live mode (a choice kept in this browser by a cookie, so it stays on from page to page; a meta refresh, no script, same CSP); it pauses while a signed-in person has a decision form or a dialog open. The overview can show a connect wizard (`?connect=<step>`): four plain pages in a dialog that show the `agents install` and `claude mcp add` commands for the person to run, and read, without writing, the hook and Codex files and Claude Code's `~/.claude.json` to say which steps are done.
- Context: agent instruction files (AGENTS.md, CLAUDE.md, GEMINI.md) appear in agent context as one summarized line instead of one line per file.
- Approving from the browser: see "Linked projects and browser approvals (v0.6)".

## Linked projects and browser approvals (v0.6)
- **Linked projects:**
  - A person links related repositories with `projectbrain links add <project>`, for example a SaaS and its plugins. The link is stored in the linking project's database; the linked project must be registered.
  - The `linked` context section then shows the linked projects' active decisions and rules, labelled with the project name (rules as "mandatory there"). Proposals are never shown.
  - Read-only: nothing is ever written to a linked project, and no MCP tool adds, removes or changes links.
  - A missing linked project produces a context warning, not an error.
- **Browser approvals:** on when a person starts `projectbrain ui` from an interactive terminal, off with `--read-only` (opt-in in v0.6, the default since v0.9). Guarded as described in the Threat model.

## Token savings and the simple dashboard (v0.7)
- **What is measured:** every `pb_get_context` result carries `savings: {deliveredTokens, equivalentTokens, savedTokens, sourceFiles, sourcePaths}`, and the MCP server records each delivery in `context_deliveries` (migration 0006: actor, task, the three numbers, time). The session-start hook's text is recorded too, as a cost that saves nothing (`kind` 'brief'; only when run by the installed hook), and so are the answers of all other tools (`kind` 'answers', one row per agent and day). The dashboard shows the totals per project. Recording is not a journal event; a failed write never withholds the context.
- **An estimate, and labelled as one everywhere:** whether an agent would have opened a file is not known, so savings are never called measured or proven. The dashboard shows two numbers that are not netted against each other.
  - **Given** (the cost) is everything ProjectBrain put into agent sessions: each context, each session-start text and the answers of all other tools. The tool definitions (`TOOL_DEFINITION_TOKENS`, about 3,100 tokens) are shown separately, because not every client loads them all.
  - **Estimated saving** counts only files the agent probably did not have to open because the context carried what the file is opened for: discovery facts of the kinds in `SAVINGS_FACT_KINDS` (frameworks, scripts, workspaces, engines, package manager and similar manifest content), as memory items or through the stack line. Facts that only name a file or give its title (README titles, Dockerfiles, compose services, CI workflows, tsconfig, lockfiles, the git branch), memory written by agents or people, and rules, decisions, tasks, notes and questions do not count. Each file counts once per MCP server process and content version, at most 32 KB, and only while its facts are active, minus the lines that stood in for it; the baseline is never below the delivered size. Every counted file is listed (`sourcePaths`), so the claim can be checked.
  - The first method counted every file behind any fact in the context, including README files the agent only saw a title of; it overstated savings several times over. The second counted a file again with every context of a session, and files whose facts were stale. Rows of both stay in the database (`method` 1 and 2; now 3) and are left out of every total; the dashboard says how many.
- Both sides use the same estimate, about 4 characters per token. Contexts requested with `projectbrain context` are not counted. What ProjectBrain saves by keeping decisions, notes and blockers across sessions is real but cannot be counted without guessing, so it is not counted.
- **Preview:** the dashboard also shows what one full context costs right now, computed without re-hashing sources and without recording anything (`getContext(..., {checkSources: false})`).
- **Simple dashboard:**
  - The project menu: Overview, Approvals, Tasks and Phases; Knowledge (decisions, rules, memory, questions); Activity (handoff notes, journal); System (token savings, health). Every older URL still works.
  - The overview opens with a sentence on what agents did since the last visit, next to a model of the project's memory in which one light stands for one record (or for a stated number of them). Four tiles follow: the agents and what each works on, tokens given, phases or tasks done, and health. Then what waits for you (approvals as one decision form for a signed-in person, always with the `projectbrain review` command, and blocking questions with their own answer form), the current work as lanes of task cards (in progress, in review, ready, blocked), a phases summary when there are phases, recent activity, and the linked projects and stack.
  - The home page lists projects: the latest agent activity, what waits for you, work in progress and tokens saved.
  - Agent instruction files are folded away on the memory page. Dates use one English format whatever the machine's locale. Text contrast meets WCAG AA in light and dark themes.

## Approvals without friction (v0.9)
Approving one request at a time with a typed code per request is too slow to use: a person with eight pending requests would need eight commands and eight codes.
- **Dashboard:**
  - `projectbrain ui` from a person's terminal opens the browser already signed in.
  - The waiting list is one form. Each request has a checkbox and one-click Approve and Reject buttons; above the list are "Reject selected" (with one reason field), "Approve selected" and "Approve all".
  - Rejecting always needs a reason. The first button of the form is "Reject selected", so Enter in the reason field can never approve anything.
  - Approving a mandatory rule shows a confirmation dialog with the rule text first; Reject without a reason opens a dialog that asks for one; failures appear in a dialog. Dialogs are server-rendered `<dialog open>` elements with the page behind them inert, so no script is needed.
  - Posts are accepted with a loopback `Origin`, or with `Origin: null` plus `Sec-Fetch-Site: same-origin`; the dashboard sends `Referrer-Policy: same-origin` (with `no-referrer`, browsers send `Origin: null`).
  - **Answering questions:** a signed-in person can answer an open question on the Questions page, on its own page and on the overview. The post has the same guards as a decision (session cookie, same origin, single-use form token that is valid for the questions and versions the form showed and for nothing else) and is recorded as `ui:user`. A question that changed or was answered meanwhile is refused. Changing an answer stays in the terminal.
  - The overview shows the same form. A failure on one request does not undo the others; the result names each one.
- **Terminal:**
  - `projectbrain review` goes through the pending requests one by one: a = approve, r = reject (asks for a reason), s = skip, q = stop. Then it lists the choices and asks for one confirmation code.
  - Without a terminal, or with `--json`, it prints the list as before (`review list` still exists).
  - `review approve A-1 A-2 …` and `review reject A-1 A-2 … --reason` decide several requests with one code.
- **Opening the browser** is the only place where ProjectBrain starts a process: `apps/cli/src/open-browser.ts` accepts only `http://127.0.0.1:<port>/…` URLs and passes them as one argument without a shell. The boundaries test allows exactly that file.

## Language, theme, search and icons (v0.9)
- **Settings:** `~/.projectbrain/config.json` (`projectbrain-config` v1: `language` en|tr|es|pt|de|fr|ru|zh|ja|ko, `theme` auto|light|dark, `color` pine|emerald|forest|petrol|midnight|plum|graphite, `updates` on|off), validated with Zod and written under a lock with an atomic rename. A broken file is reported and never overwritten; the dashboard then uses the defaults. CLI: `projectbrain config [get] | set | unset`.
- **New versions (v1.1):** the only network request ProjectBrain makes, off until the person says yes. The dashboard asks a signed-in person once, on the project list or a project's overview (setting `updates`; changeable under Settings by a signed-in person or with `config set updates`). When on, the dashboard's server, not the browser, reads the version number tagged `latest` for the package from registry.npmjs.org, at most once in 24 hours for the whole computer (`~/.projectbrain/updates.json`), with a 5 second limit and no redirects. The request holds no data about the person or their projects; npm sees the IP address. Only a plain x.y.z is accepted from the answer. A newer version shows a notice with the update command, which this browser can put away until the version after it. Failures are silent, and nothing is ever downloaded or installed. The CLI, the MCP server and the hook make no request.
- **Dashboard language:** a browser cookie (`pb_lang`), then the settings, then Accept-Language, then English. Source strings stay English; translations live only in `packages/web/src/i18n.ts` (Turkish) and `packages/web/src/i18n/` (Spanish, Brazilian Portuguese, German, French, Russian, Simplified Chinese, Japanese, Korean; translated with AI, not yet checked by native speakers), one catalog per language with the same shape. Stored text is never translated. Dates and numbers follow the language. Fixed text agents receive (tool descriptions, section titles, warnings) stays English; records follow the record language (v1.0).
- **Terminal language:** messages, prompts, help texts and command-line errors follow the `language` setting, English by default and in every language without a terminal catalog (all but Turkish). Messages are written in English where they are used (`tx('Removed {name}.', { name })`) and map to other languages in `apps/cli/src/i18n-<lang>.ts`; a test checks that every message and help text has a translation with the same placeholders, and that none is unused. `--json` runs in English. Core writes its errors and check messages as `msg('{ref} does not exist', { ref })` (shared): the text stays English for agents, MCP and --json, and the terminal matches it back to the template to translate it. Everything agents receive (hook, context, MCP, installed files) stays English. Status values in brackets stay as they are typed.
- **Theme:** a `pb_theme` cookie, then the settings, then the system. The page carries `data-theme`; forced themes override `prefers-color-scheme`.
- **Dashboard color:** pine is the stylesheet as written; another color is the same stylesheet with the greens of the dark plates, lines and text turned to its hue at the same lightness (`colors.ts`), served as `/style.css?color=<name>`. Colors that mean something (kinds of record, states, charts) stay. A test checks the contrast of every color in both themes.
- **Settings in the browser:** `GET /settings?lang=..&theme=..&color=..&back=..` sets HttpOnly, SameSite=Strict cookies and redirects only to a local path. This changes the browser, never a project.
- **Search:** a GET form on every project page (`/p/<uid>/search?q=`) using the existing temporary FTS index, so nothing is written. The CSP allows `form-action 'self'`; POST is still refused unless browser approvals are on.
- **Layout:** two columns on the overview at 1500 px and wider; nothing overflows at 390 px.
- **Icons:** Lucide (ISC) through the `lucide-static` dev dependency; `scripts/sync-icons.mjs` copies only the icons in use, with their license, into the source. They are inline SVG, so the CSP stays the same.
- **Repository language (see AGENTS.md):** source strings in English; UI translations only in the catalogs.
- **Long lists:** decisions, rules, memory, questions, handoff notes, past approval requests and the journal are read from the database a page at a time (25, 50, 100 or 200 rows, never more), with search, status tabs and filters in the address. Every record has its own page. A project with thousands of records costs a page view no more than its own rows and counts.
- **Live pages (v1.1.2):** Live is a choice of the browser (cookie), off by default. A live page carries the dashboard's only script, `/live.js`, allowed by a nonce of that one response, together with `connect-src 'self'`; every other page allows no script. The script listens to `/live` (server-sent events, same-origin only), fetches the same page again when a project database changes (file size and time are looked at every 0.7 s while a page listens; every 30 s for relative times) and puts only the differences in, so scroll positions, focus and typed text stay. A page with a form that posts (approvals, answers, settings, the question about new versions) never carries the script and is not updated; when such a form comes up, the live page is loaded anew without it. New and moved cards are drawn with an effect, left out for people who ask for reduced motion. Without scripts a live page reloads every 10 seconds.
- **Charts:** drawn on the server as SVG and HTML with D3's `d3-shape` and `d3-array` (ISC), so they need no script.
- **Browser cookies besides language, theme and color:** `pb_fold` (texts under waiting requests folded; the page then offers no "Approve all") and `pb_seen_<project>` (time of the last visit, for "while you were away"). Both are HttpOnly, SameSite=Strict and stay on this machine.

## Record language (v1.0)
Records are in the project's own language, the repository in English, the interface in each person's language.
- **What it is:** the language a project's rules, decisions, questions, memory entries, task titles and handoff notes are written in. One per project, stored in `projects.record_language` (migration 0007); null means English, so existing projects keep working as before.
- **Values:** any BCP 47 language code that `Intl` knows (`tr`, `de`, `pt-BR`…), validated with Zod and stored in canonical form. Agents write the records, so a language needs no catalog to be usable.
- **Who sets it:** a person, with `projectbrain language <code>` (`--clear` goes back to English) in the project folder or with `--project`. There is no MCP tool for it. A change is journalled as `project.record_language_set`; a repeat of the same value is not.
- **What agents get:** `pb_get_context`, the MCP server instructions and the session-start hook (`context --brief`) add one line: "Write the rules, decisions, questions, memory entries, task titles and handoff notes you propose for this project in Turkish (tr); keep code, file names and commands as they are." `ContextResult` carries `recordLanguage`. Nothing is shown for English.
- **Records ProjectBrain writes itself:** discovery fact summaries and approval summaries ("Zorunlu kural R-7: …") are record templates (`rec()` in core). The CLI, which also starts the MCP server and the dashboard, registers their translations from `apps/cli/src/i18n-tr.ts` (`TR_RECORDS`); a test checks every template has a translation with the same placeholders. A language without a catalog gets English for these.
- **Existing records:** never rewritten, except discovery facts: `projectbrain init` updates their summaries in place (same key and value, new text), so changing the language and running `init` again switches them.
- **Dashboard:** Settings shows each project's record language and how to change it. Stored text is still never translated; the interface language stays a personal choice (`pb_lang`, settings), and adding one means adding a catalog with the same shape.

## Who is working on a card (v1.0)
- ProjectBrain has no assignee field and this adds none. The dashboard derives the worker of a task from the journal: the actor of the latest agent step on it (status change, edit, evidence, handoff note). People's steps do not change the worker.
- The worker is **working now** while that agent was active in the project in the last 10 minutes (`WORKING_MINUTES`, journal or context read); the card then gets a green ring and a pulsing "Working now" marker, and the agents panel on the overview shows the task each agent is on. Otherwise the card names the last worker and when.
- Only cards in progress and in review are looked up, and only the ones shown. With Live on, the board follows agents as they work.
- Actor names are self-reported (see Threat model), so this is information, not proof.
- Known agents are shown with their brand mark (Claude, Codex, Cursor, Gemini, GitHub Copilot, Windsurf, Cline, DeepSeek, Mistral, Ollama, Perplexity), matched from the agent name; others keep a letter avatar. The marks come from Simple Icons (CC0) and are trademarks of their owners, used only to identify the agent.

## Large boards (v1.0)
- **Columns:** each board column shows its 10 most recently updated tasks, with the real count in the header. "Load 10 more (n left)" adds ten (`?ready=20`, at most 500 per column) and jumps to the first new card; the column scrolls inside itself. Plain links, no scripts.
- **Filter:** a GET form on the board: text in the title or description, or a reference such as T-12 (LIKE with escaped wildcards), phase, the agent that created the task, "needs review". Values the page did not offer are ignored. The filter changes the counts and stays in the address.
- **Cost:** one count query, one query per column and one evidence query for the shown cards (migration 0008 adds the index `tasks (project_id, status, updated_at)`). The doctor reads evidence, tasks and blocking questions in bulk; the overview's health badge and every page's journal state resume the journal check from the last verified event in that process. A full walk still runs in `projectbrain status`, `doctor`, the Health page and exports.

## Importing an existing plan (v1.0)
Purpose: a project that already keeps its phases, decisions, questions and answers in files (for example `docs/phases/F44-....md`) gets them into ProjectBrain without typing them in, and is then run from here. A new project adds the same records step by step as work goes on.
- **Who reads the files:** the agent in the person's own session (Claude Code, Codex, …). ProjectBrain itself has no LLM or API key, sends nothing over the network and does not interpret documents. The agent writes one JSON package inside the repository (by convention under `.projectbrain/imports/`, which is git-ignored) and proposes it with `pb_request_approval` (type `import`, `file`) or `projectbrain imports propose <file>`. No new MCP tool: the tool count stays seven.
- **Package:** `{ title, phases: [{ key, name, state, stateNote?, description?, source?, tasks: [{ key?, title, status, description? }] }], decisions: [{ key, title, decision, context?, phase?, source? }], questions: [{ key, text, answer?, blocking?, phase?, source? }] }`, validated with Zod (unique keys, phases that decisions and questions name must be in the package, at most 20 000 items). Phase states: planned, in_progress, waiting, on_hold, to_verify, done; task statuses exclude in_review. Every cited `source` is read through the safe reader: no files outside the repository, nothing on the secret deny list, at most 512 KB; its hash is stored.
- **Nothing is active until a person approves the whole package** (an exception to "phases change only by a person at a terminal", like the phase reports below): agents can propose phases, but only inside a package, and only `approve` in core/trusted applies it, from a terminal or a signed-in dashboard session. Rejecting writes nothing; the rejection is final for that package. The dashboard and `review` show what the package holds (phases with state and task counts, decisions, questions) before the decision.
- **Applying:** one transaction. Phases are appended in package order with their key, stated state and note; tasks join their phase; decisions become active and user-approved (approved with the package, which `doctor` accepts); questions are open, or answered with the answer the plan records (`answered by import:I-n`). New tasks inherit their phase's review requirement. Tasks that arrive done get one evidence item "Done according to <source>" instead of a test run. Events: one per phase and one `import.applied` with the counts, not one per item.
- **Re-import:** items are matched by key (tasks by phase key plus their key or title). A matching phase takes the new name, description, state and note; a matching task the new status (left out, it keeps its status; a task in review is left to the review; reopening a done task starts a new evidence round); an open question the recorded answer; a decision is never rewritten (a change needs its own superseding proposal).
- **Completion gates:** approving a package is not the review of its tasks and does not skip what a task waits for. A task reported done keeps its status while a dependency is not done (after the package either) or a blocking question is open. A task that requires review never becomes done through a package: it goes to `in_review` with its own review request when its whole gate is met, and otherwise keeps its status (a new one starts `in_progress`). Any other task becomes done when the person approves the package. The outcome is worked out for the package as a whole before anything is written, so the order of the tasks does not matter; the preview and the applying use the same calculation, and the preview names what is missing. Blocking questions count as they were before the package, even when the same package answers them. Applying keeps the result with the package, each task with the status read back from the database, so an applied package keeps saying what it did and adds today's status when a task moved on. A package applied before results were kept shows its tasks as they are today.
- **Freshness:** cited files join the freshness check. When one changes, its phase shows "changed since the import"; the agent imports again.
- **Phase state:** a phase now has an optional stated state and note (migration 0009), set by an import or by a person with `phases edit --state … --note …`; without one, the state is derived from the tasks as before.
- **Dashboard:** a Phases page (open phases first, ordered by what needs a person: waiting, in progress, to verify, on hold, planned; done phases folded), a phase page (what it waits for, its notes rendered from a small safe Markdown subset, its tasks, decisions and questions, the source file), a phases summary on the overview, and open blocking questions from an import in "Waiting for you".
- **Keeping it current:** after the import, agents usually keep working phase by phase in the project's own files and would never tell ProjectBrain a phase started or finished. Three additions close that gap:
  - *Agent phase reports:* `pb_request_approval` type `phase` with `key`, `state`, optional `name` (required for a new key), `state_note`, `description`, `source_path` and `tasks`. ProjectBrain turns the report into a one-phase package; it waits for a person like any import, so phases still change only with a person's approval. Fields left out keep the phase's current values; the note is kept only while the state stays the same; a cited file that has moved is dropped. Still seven MCP tools.
  - *Session-start brief:* in a project with imported phases the brief tells the agent the plan is kept as phases here, to report a phase it starts, finishes or adds, and to ask the person questions with `pb_question` so they show in the dashboard. The agent instruction section and the MCP server instructions say the same.
  - *New phase files:* ProjectBrain learns the pattern from imported phases whose file name starts with their key (`docs/phases/F44-....md`), lists only those folders (names only, never contents, deny list applied) and points out Markdown files whose key no imported phase has, in the brief, on the Phases page and on the overview.
- **Limits:** the quality of a package depends on the agent that built it; the person reviews it before approving. Items cannot be removed one by one from a pending package: reject it and ask for a new one.

## Non-goals
No hosted web app, cloud sync, team sharing, custom LLM, autonomous multi-agent execution, IDE plugins or billing in MVP. Avoid premature abstractions and excessive dependencies.

## Licensing and open-core boundary
- This repository (CLI, core, db, shared, MCP server and web dashboard) is licensed under Apache-2.0. Copyright: Can Özkan Özarpacı.
- A future hosted service, for example sync or team features, lives in a separate repository under its own license. It builds on documented interfaces such as the export format and a future sync protocol, not on private hooks in this code.
- The local product stays complete. Features are not removed or restricted here to push people toward the hosted service.
- Runtime dependencies must stay permissively licensed (Apache-2.0, MIT, ISC, BSD) so they can also be used in a closed service. Check new dependencies before adding them.
- The name "ProjectBrain" is protected as a trademark, not by the code license.

## Changelog
- v1.1: the redesigned dashboard after DESIGN.md (the brain of the project's records, seven colors, record pages, search, filters and paging everywhere); answering questions in the dashboard and handing the answers to agents (`pb_question wait`); approvals that hold only for what was shown; databases from elsewhere refused until a person accepts them; stored versions cleaned of addresses and tokens; savings called an estimate and counted once per session (method 3); one copy of the database before migrations; the acceptance screen for foreign databases shows every text column agents can get, read from the schema; an optional daily look for a new version on npm, after the person said yes; the dashboard in ten languages.
- v1.0: record language per project (agents are told the language; discovery facts and approval summaries are written in it); who is working on a card; large boards (10 cards per column, load more, filter), bulk doctor checks and resumable journal checks for pages; importing an existing plan (packages of phases, tasks, decisions and questions read by the agent, applied only after a person approves the package; agent phase reports; stated phase states; Phases pages); every review asks a person; update notices for a running dashboard or MCP server.
- v0.9: approvals without friction: browser approvals by default for a person at a terminal, batch decisions in the dashboard and the terminal, no typed code in the browser, a confirmation dialog for mandatory rules. Also dashboard language and theme settings, terminal translation, search box, wide and narrow layouts, Lucide icons, the getting-started checklist, live refresh kept across pages, the connect wizard, shorter `review` cards, the redesign after DESIGN.md (lanes instead of metric tiles on the overview, one theme button, language and system theme only in Settings) and the read-only system section in Settings (dashboard, data folders, per-project database size, migrations, record counts and latest MCP session).
- v0.8: release readiness: `agents install --no-instructions`, the registry lock, CI, and one npm package named `projectbrain` with the internal packages bundled instead of one package per `@projectbrain/*` workspace.
- v0.7: measured token savings and a simpler dashboard.
- v0.6: linked projects (read-only) and opt-in browser approvals; English-only repository.
- v0.5: multiple projects and the local dashboard.
- v0.4: Apache-2.0 license, NOTICE, and the open-core boundary section.
- v0.3: `pb_task create`; phases changed only by a person at a terminal instead of through proposals; evidence without named criteria covers all criteria.
- v0.2: added Storage, Threat model and Agent integration sections; consolidated MCP tools from 15 to 7; moved task basics before MCP so context has tasks to serve; moved the event journal into the first stage; defined evidence as attestation with an optional human-review gate; defined on-demand freshness checks.
- v0.1: initial specification.
