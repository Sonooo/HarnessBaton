# HarnessBaton business requirements and delivery plan

Developers must be able to leave a provider mid-task and resume locally without a final response, new subscription or disclosure to a relay. The unit of portability is evidence plus Git state. Provider identities, authority and hidden reasoning stay behind.

## Architecture

A TypeScript CLI resolves an enrolled Git root. Read-only input adapters translate explicitly supplied records into ordered public events. Lifecycle notifications and manual checkpoints feed the same engine. SQLite holds local session lineage, incremental events and immutable snapshot references. ZIP is the exchange boundary. A deterministic renderer separates observed work, reported decisions and outstanding checks. A target adapter offers reviewed context for a fresh conversation. An optional stdio MCP process and portable skill expose a subset of CLI operations.

Trust boundaries include local provider input, Git paths, archives and target prompts. Reject unsafe or incomplete recovery data, preserve interrupted conversations, and require human approval for changes. No automatic network calls, shell replay or native database writes.

## Phased implementation

1. Verify documented harness surfaces, runtime, npm naming and capability boundaries. Define the versioned public record and installation workflow.
2. Implement enrollment, consent, local journaling, lifecycle capture, redaction and crash fallback.
3. Snapshot index and working tree independently. Validate portable bundles and preview recovery against the exact base before applying to clean checkouts or new worktrees.
4. Add target previews, context delivery, local MCP and skill workflows. Prefer a fresh conversation wherever native formats lack safe cross-provider semantics.
5. Exercise a failing feature through interruption, offline export, recovery and two target handoffs. Test hostile archives, conflicts, packaging and compatibility. Ship documentation and cross-platform CI.

## Release criteria

A disposable fixture must preserve staged, unstaged, binary and explicitly selected new files, retain a failed test and pending work after interruption, and pass after continuation. Dirty checkouts must remain unchanged. Distinguish simulated provider interactions from live verification. Publishing, hosted sync, dashboards and provider quota management are outside this release.

## MVP operating model

Each enrolled checkout has a separate database. The latest checkpoint is the default selection. Import allocates a new local timeline and keeps the origin checkpoint ID. One active task per checkout avoids ambiguous ownership. Use separate worktrees for concurrent agents.

The baseline for all five adapters is an inspectable handoff. Codex and Claude additionally support explicit CLI startup. OpenCode, Antigravity and Copilot use manual context delivery. Native imports remain gated on a documented isolated import contract. No private session database is modified.

## Universal v2 Migration Engine

HarnessBaton v2 extends the offline MVP with a Universal Full Chat Session Migration and Restoration Engine:

- **Normalized conversation schema (`harnessbaton/2`)**: Preserves full ordered messages, parent-child links, roles, timestamps, tool calls/results, terminal exit codes, extractive context chunks, session lineage, redaction counts, and SHA-256 `checksums.json` (`SESSION_FORMAT_V2.md`).
- **Local SQLite v2 + FTS5**: Auto-migrates v1 databases (`user_version < 2`), deduplicates messages by content hash, indexes full transcripts with SQLite FTS5, stores migration reports, and uses PID/TTL session locking.
- **Read-only historical discovery**: Explicit opt-in adapters for Codex rollouts (`~/.codex/sessions`), Claude Code JSONL (`~/.claude/projects`), OpenCode official CLI (`opencode session list/export`), and VS Code Copilot `workspaceStorage` (with extensible registration slots for Cursor, Gemini CLI, and GitHub Copilot CLI). Never mutates original provider databases or reads hidden reasoning/credentials.
- **Capability-based restoration (Strategies A–D)**: Honestly distinguishes native same-harness restoration (Strategy A, OpenCode export only) from cross-provider Full context + MCP continuation (Strategy C) and portable Markdown fallback (Strategy D).
- **Optional encryption**: `harnessbaton-enc/1` wraps v2 archives with `scrypt` + `aes-256-gcm` using an environment-variable passphrase.
- **Expanded MCP server**: 22+ read-only retrieval/search/lineage/migration tools with pagination, token budgets, project isolation, opt-in `--allow-discover`, and one-shot `--allow-save` / `--allow-export`.

Hosted sync, SaaS dashboards, provider quota management, unauthorized native database writes, and command replay remain explicitly out of scope.
