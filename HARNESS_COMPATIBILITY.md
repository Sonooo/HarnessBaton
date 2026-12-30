# Harness Compatibility Matrix & Verification Report

This document distinguishes **automated fixture tests** (`tests/core.test.mjs`, `tests/v2.test.mjs`) from **live installed-harness checks** run on Windows (Node.js `v24.12.0`, Git `2.45.1`).

## Installed Harnesses Probed

| Harness | Installed Version | Discovery (Live Read-Only) | Native Cross-Provider Import | Highest Verified Cross-Provider Strategy | Live CLI Notes |
| --- | --- | --- | --- | --- | --- |
| **OpenAI Codex** | `0.180.0` | **Verified** (16 rollout sessions, 16 completed) | Unsupported (`codex resume` is Codex-only) | **Strategy C** — Full context + MCP + CLI launch | `codex exec --json --sandbox read-only` streamed valid JSONL captured cleanly by `capture --from codex --batch` (`count: 2, invalid: 0`). Non-interactive turn hit user approval policy (`status: 1`). |
| **Claude Code** | `2.1.353` | **Verified** (4 project sessions: 1 completed, 3 interrupted) | Unsupported (`claude --resume` is Claude-only) | **Strategy C** — Full context + MCP + CLI launch | `api-request-route` credential records, thinking blocks, and cost-state blobs are strictly excluded. `claude -p --output-format json --permission-mode plan` timed out at 45s on the configured custom `nvidia-nim/...` model endpoint. |
| **OpenCode** | `2.6.4` (bundled Desktop CLI) | **Verified** (`opencode session list --format json` exited 0; 0 sessions present) | Same-harness Strategy A only (`opencode session import`); cross-provider unsupported | **Strategy C** — Full context + MCP + `opencode run --file HANDOFF.md` | Desktop bundled CLI discovered under `%LOCALAPPDATA%\Programs\ai.opencode.desktop\opencode-cli.exe`. |
| **GitHub Copilot (VS Code)** | VS Code `1.151.1`, Copilot Chat `0.79.0` | **Verified** (1 `workspaceStorage` session, 1 completed) | Unsupported (no official programmatic UI import API) | **Strategy C** — Full context + MCP | Raw tool inputs/outputs and diffs omitted from imports; UI continuation requires opening the folder in VS Code and referencing `HANDOFF.md`/`CONTEXT.md` or MCP. |
| **Google Antigravity** | IDE `2.10.0` (no standalone `agy`) | Manual / hooks only (no public session-list CLI) | Unsupported | **Strategy C** — Full context + MCP | `switch --to antigravity --full --yes --replace` verified generating `HANDOFF.md` + `CONTEXT.md` with early verification code retrievable via FTS5/MCP. Interactive IDE UI driving is not automated. |

## Newly Supported Harnesses (v0.3.0 — All 8 Harnesses / 56 Pairs)

| Harness | Status | Discovery Surface | Hooks | Live Local Check |
| --- | --- | --- | --- | --- |
| **Cursor IDE & CLI** (`cursor`) | Supported | `~/.cursor/chats/` (`$CURSOR_HOME/chats`) | `.cursor/hooks.json` | Not installed locally; automated discovery, redaction, hook merge & 56-pair tests verified. |
| **Gemini CLI** (`gemini`) | Supported | `~/.gemini/tmp/**/chats/session-*.jsonl` (`$GEMINI_HOME/tmp`) | `.gemini/settings.json` | Not installed locally; automated discovery, thought exclusion, hook merge & 56-pair tests verified. |
| **GitHub Copilot CLI** (`copilot-cli`) | Supported | `~/.copilot/session-state/**/events.jsonl` (`$COPILOT_HOME/session-state`) | `.github/hooks/harnessbaton-cli.json` | 9 local `events.jsonl` files detected under `~/.copilot/session-state` (read-only allowlist verified); standalone CLI binary shim not yet installed. |

## All 56 Directional Migration Pairs

Automated fixture coverage in `tests/v2.test.mjs` verifies all **56 directional pairs** (`8 × 7`) across `codex`, `claude`, `antigravity`, `copilot`, `opencode`, `cursor`, `gemini`, and `copilot-cli`, plus an 8-harness sequential migration chain preserving early verification code `HB-HOP-5512` and FTS5 retrieval. Every cross-provider pair uses **Strategy C** (`uiVisibleHistory: false`, `modelContextAvailable: true`).

### Earlier 20-Pair Live Notes (v0.2.0 Windows Probe)

Legend:
- **Strategy**: `A` = Native restoration, `B` = Structured reconstruction, `C` = Full context + MCP continuation, `D` = Markdown fallback
- **Fixture**: Automated end-to-end verification in `tests/v2.test.mjs` (matrix + 6-hop chain + FTS5/MCP)
- **Live**: Actual installed-harness check status on this machine

| Source | Destination | Strategy | Native UI History | Model Context | Automated Fixture | Live Harness Status |
| --- | --- | --- | --- | --- | --- | --- |
| codex | claude | C | No | Yes | Verified (`tests/v2.test.mjs`) | Partially supported (discovery + `CONTEXT.md`/`HANDOFF.md` verified; `claude -p` timed out on custom model) |
| codex | antigravity | C | No | Yes | Verified (`tests/v2.test.mjs`) | MCP-assisted continuation ready (IDE UI untested automatically) |
| codex | opencode | C | No | Yes | Verified (`tests/v2.test.mjs`) | Partially supported (CLI list verified; no live OpenCode session/turn run) |
| codex | copilot | C | No | Yes | Verified (`tests/v2.test.mjs`) | Partially supported (discovery verified; VS Code UI untested automatically) |
| claude | codex | C | No | Yes | Verified (`tests/v2.test.mjs`) | Partially supported (discovery + `codex exec --json` capture verified; non-interactive approval blocked) |
| claude | antigravity | C | No | Yes | Verified (`tests/v2.test.mjs`) | MCP-assisted continuation ready (IDE UI untested automatically) |
| claude | opencode | C | No | Yes | Verified (`tests/v2.test.mjs`) | Partially supported (CLI list verified; no live OpenCode turn run) |
| claude | copilot | C | No | Yes | Verified (`tests/v2.test.mjs`) | Partially supported (discovery verified; VS Code UI untested automatically) |
| antigravity | codex | C | No | Yes | Verified (`tests/v2.test.mjs`) | Partially supported (`codex exec --json` capture verified; approval policy blocked turn) |
| antigravity | claude | C | No | Yes | Verified (`tests/v2.test.mjs`) | Blocked (custom `claude` model endpoint timed out at 45s) |
| antigravity | opencode | C | No | Yes | Verified (`tests/v2.test.mjs`) | Untested live turn (CLI list verified) |
| antigravity | copilot | C | No | Yes | Verified (`tests/v2.test.mjs`) | Untested live UI |
| opencode | codex | C | No | Yes | Verified (`tests/v2.test.mjs`) | Partially supported (`codex exec --json` capture verified) |
| opencode | claude | C | No | Yes | Verified (`tests/v2.test.mjs`) | Blocked (`claude -p` timed out on custom model) |
| opencode | antigravity | C | No | Yes | Verified (`tests/v2.test.mjs`) | Untested live UI |
| opencode | copilot | C | No | Yes | Verified (`tests/v2.test.mjs`) | Untested live UI |
| copilot | codex | C | No | Yes | Verified (`tests/v2.test.mjs`) | Partially supported (Copilot discovery + Codex capture verified) |
| copilot | claude | C | No | Yes | Verified (`tests/v2.test.mjs`) | Blocked (`claude -p` timed out on custom model) |
| copilot | antigravity | C | No | Yes | Verified (`tests/v2.test.mjs`) | Untested live UI |
| copilot | opencode | C | No | Yes | Verified (`tests/v2.test.mjs`) | Untested live turn (CLI list verified) |

## Honest Disclosures

- No harness currently exposes an officially documented **cross-provider native chat UI import** contract. HarnessBaton never writes into private provider session databases or fabricates native assistant messages.
- `opencode session import <file> --directory <dir>` is reserved strictly for OpenCode-originated same-harness JSON exports (Strategy A).
- All 20 pairs are verified by automated tests for full-context bundle integrity, FTS5 search, MCP retrieval, and multi-hop lineage preservation (`Codex → Claude → Antigravity → OpenCode → Copilot → Codex`).
