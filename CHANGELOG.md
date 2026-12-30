# Changelog

## 0.3.0 — 2026-12-30

- Promoted **Cursor IDE & CLI** (`cursor`), **Gemini CLI** (`gemini`), and **GitHub Copilot CLI** (`copilot-cli`) from planned slots to fully supported harnesses (8 total harnesses, **56 directional migration pairs**):
  - Added read-only allowlisted discovery loaders in `src/discover.ts` (`~/.cursor/chats`, `~/.gemini/tmp/**/chats/session-*.jsonl`, and `~/.copilot/session-state/**/events.jsonl` excluding `system.message`, `instruction.update`, reasoning/encrypted fields, permissions, telemetry, and thoughts).
  - Added reversible hook install/merge/uninstall support for `.cursor/hooks.json`, `.gemini/settings.json`, and `.github/hooks/harnessbaton-cli.json`, plus `cursor`/`gemini`/`copilot-cli` file capture (`capture --from --input`, `track --input`).
  - Added `cursor-agent` / `Cursor.app` / `Cursor.exe`, `gemini`, and `copilot` detection in `doctor` and updated `checkOrigin` to accept `workspace_roots`.
  - Updated `docs/` site, 56-pair compatibility matrix, `README.md`, and `HARNESS_COMPATIBILITY.md`.
  - Preserved full `harnessbaton/1` and `harnessbaton/2` backward compatibility (`schema/*.v1.json` unchanged).

## 0.2.0 — 2026-12-30

- Added GitHub Pages documentation site (`docs/` + `.github/workflows/pages.yml`) with interactive Migration Command Builder, 20-pair compatibility matrix, searchable CLI/MCP references, and harness playbooks.
- Refreshed `README.md` for both GitHub and npm (`harnessbaton@0.2.0`).

- Added **Universal Full Chat Session Migration and Restoration Engine** (`harnessbaton/2`) while preserving full backward compatibility with `harnessbaton/1` bundles and CLI commands:
  - Normalized v2 schemas (`schema/message.v2.json`, `schema/session.v2.json`, `schema/manifest.v2.json`), `examples/session.v2.zip`, and `unpackAny` auto-detection.
  - Optional encrypted bundle envelope `harnessbaton-enc/1` (`scrypt` + `aes-256-gcm`, `--encrypt --passphrase-env VAR`).
  - SQLite schema v2 migration (`PRAGMA user_version=2`) with **SQLite FTS5** full-text search, content-hash deduplication, tool/terminal history, session lineage, migration reports, and PID/TTL session locking.
  - Extensible harness capability registry (`src/registry.ts`) covering all 5 current harnesses (20 directional pairs) plus planned adapter slots (`cursor`, `gemini`, `copilot-cli`).
  - Read-only historical session discovery adapters (`src/discover.ts`) for Codex rollouts, Claude Code JSONL (excluding `api-request-route` credentials and thinking blocks), OpenCode official CLI, and VS Code Copilot `workspaceStorage`.
  - Deterministic local context window engine (`src/context.ts`) with token budgeting, ~2k-token chunks, extractive summaries, `CONTEXT.md` + enhanced `HANDOFF.md`, and FTS5 related-context retrieval.
  - New CLI commands: `discover`, `history`, `inspect`, `compatibility`, `track`, `sync`, `migrate`, `resume`, `switch --full / --wizard`, `export --full / --encrypt`, `import --from / --session`, `restore --full`.
  - Expanded MCP server to 22+ tools with pagination, token budgets, project isolation, opt-in `--allow-discover`, and preserved one-shot write grants.
  - Updated `skills/handoff/SKILL.md`, `BRD.md`, `SECURITY.md`, `README.md`, and added `ARCHITECTURE.md`, `SESSION_FORMAT_V2.md`, `HARNESS_COMPATIBILITY.md`, and `MIGRATION_GUIDE.md`.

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
