# Agent instructions — ProjectBrain

Read `PROJECT_SPEC.md` before changing code. Treat it as the product contract; explain any proposed deviation and request approval before implementing it.

## Working agreement
1. Work in small, reviewable milestones agreed with the maintainer; do not start the next one without approval.
2. Before coding, inspect the repository, propose a short implementation plan and identify ambiguities. Ask only questions that truly block safe progress.
3. Favor small, tested increments and clear boundaries: shared <- db <- core <- (cli | mcp | web). Core must not import MCP or CLI; mcp and web import only shared and core.
4. Use TypeScript strict mode, Zod at trust boundaries, parameterized database access and migrations.
5. Keep local-first behavior; do not add external SaaS dependencies, telemetry or API keys.
6. Discovery must be read-only and safe: never run untrusted repository scripts, never ingest .env, credentials or private keys.
7. Human approvals cannot be forged or granted through agent MCP tools.
8. Add automated tests for new behavior; run `pnpm typecheck` and `pnpm test` and report actual results, not assumed success.
9. Maintainers may keep a status log and plans in `_local/` (ignored by git, so it does not exist in a fresh clone). If it exists, update `_local/IMPLEMENTATION_STATUS.md` with completed work, decisions, open questions, tests and next actions after each milestone.
10. Never call a milestone complete until its acceptance criteria pass.
11. ProjectBrain is a global product: write everything in the repository in English (code, comments, docs, CLI and dashboard text, error messages, commit messages), whatever language the conversation is in. The only exception is UI translations: they live in the translation catalogs (`packages/web/src/i18n.ts`, `packages/web/src/i18n/`, `apps/cli/src/i18n-tr.ts`), keyed by the English source text. ProjectBrain records (rules, decisions, questions, memory, handoff notes in `.projectbrain/`) are data, not repository text: write them in the project's record language (`projectbrain language`).
