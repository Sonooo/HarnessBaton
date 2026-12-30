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

A successful release candidate must pass the local interruption, recovery, retention, hook ownership, adversarial archive, MCP grant and npm installation tests. Hosted cross-platform CI and live provider compatibility are separate verification steps. Native support for additional harnesses, richer semantic extraction and encrypted storage can follow without changing the offline CLI contract.
