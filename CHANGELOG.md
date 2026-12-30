# Changelog

## Unreleased

- Canonicalized hook origin and launch target paths with `realpathSync.native` so Windows 8.3 short paths and path-casing differences match the enrolled repository root.
- Added npm package metadata (`repository`, `homepage`, `bugs`, `keywords`) and a `harnessbaton` bin alias alongside `agent-session`.
- Updated `README.md` for the published `0.1.0` npm release and added Prettier format checking to CI.
- Added Git minimum-version and `agent-session` `PATH` checks plus macOS/Linux bundle discovery to `doctor`.
- Expanded test-outcome detection (`vitest`, `jest`, `pnpm`/`yarn`/`bun test`, `cargo test`, `go test`, `dotnet test`, `mvn test`, `uv run pytest`), generalized Claude passing script checks, combined OpenCode message parsing into one pass, and redacted credentialed non-HTTP connection strings and `npm_` tokens.
- Added `capture --batch` and streamed reading for files over 24 MiB, `switch --replace` (with `--yes`), and `opencode` `--launch` support (`opencode run --file HANDOFF.md`).
- Added `show`, `diff`, `switch --max-events` (with unique reported errors, preserving `harnessbaton/1` canonical bundles), and SQLite `PRAGMA user_version=1`.
- Parameterized MCP tools with Zod-validated optional arguments, dynamic version lookup from `package.json`, and sanitized plain-error messages (keeping read-only defaults and one-shot write grants).
- Added opt-in, reversible `init --hooks ... --merge --yes` config merging that leaves unrelated settings and user hooks intact on install and `uninstall --yes`.

## 0.1.0 — 2026-12-30

- Added local SQLite checkpoints, five adapter profiles and portable Git recovery.
- Added offline CLI workflows, reviewed Markdown handoffs and optional stdio MCP tools.
- Fixed missing Codex file-change evidence, commands without an exit code and recognition of PowerShell-wrapped test failures.
- Added explicit prompt capture and support for Claude Code print JSON, including duplicate reply suppression for streams.
- Detected the Windows OpenCode desktop CLI and added OpenCode 2.6 session export, terminal step and failure handling.
- Added Windows Antigravity IDE and desktop discovery. Corrected native Stop hook configuration and kept interrupted or busy turns incomplete.
- Recognized failing Node assertions following a PowerShell file read and masked user home paths in captured text.
- Detected bundled Copilot Chat in versioned VS Code installations. Preserved resolved model, tool status, reported edits and completed turns from VS Code 1.151 exports.
- Correlated Claude Bash calls with stream results by session and tool ID. Distinguished rejected attempts from failed tests and recognized explicit passing Node checks in Codex.
- Recorded shell exit codes from OpenCode streams and session exports so a completed tool can report a failed command. Added regression coverage for missing exit evidence.
- Added the v1 archive format, synthetic example, agent skill and recovery tests.
