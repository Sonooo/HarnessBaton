# HarnessBaton

Offline Git checkpoints and universal AI coding agent session migration. Move unfinished work across **Codex**, **Claude Code**, **Google Antigravity**, **OpenCode**, **GitHub Copilot (VS Code & CLI)**, **Cursor**, and **Gemini CLI** without waiting for a final summary, without a relay server, and without exposing credentials or private reasoning.

**Docs & interactive migration builder:** https://sonooo.github.io/HarnessBaton/  
**npm:** https://www.npmjs.com/package/harnessbaton  
**GitHub:** https://github.com/Sonooo/HarnessBaton

> **Requirements:** Node.js `>=24.12.0` (built-in `node:sqlite` with FTS5 and `node:crypto`), Git `>=2.40.0`, and a Git checkout with at least one commit. Works on Windows (PowerShell), macOS, and Linux.

## Install

```sh
npm install -g harnessbaton
agent-session doctor
```

Both `agent-session` and `harnessbaton` invoke the same CLI. For a one-off run without global install:

```sh
npx harnessbaton doctor
npx harnessbaton init
```

To install from source instead:

```sh
npm ci
npm test
npm pack
npm install -g ./harnessbaton-0.3.0.tgz
```

## Quickstart

```sh
cd /path/to/your-git-repo
agent-session init --yes

# Save prompts, decisions, errors, test outcomes, and approved untracked files
agent-session checkpoint --new --prompt "Fix sum" --decision "Keep CommonJS" --task "Pass check.cjs"
agent-session checkpoint --error "AssertionError: -1 !== 5" --test "node check.cjs exited 1" --include notes.txt

# Preview & execute a full-context switch to another harness
agent-session switch --to antigravity --full --dry-run
agent-session switch --to antigravity --full --yes --replace

# Switch and auto-launch CLI where supported (codex, claude, opencode)
agent-session switch --to claude --full --launch --yes --replace
```

## Historical Session Discovery (Read-Only)

Discover and import conversations created even before HarnessBaton was installed. Discovery runs strictly read-only on documented local surfaces and never modifies original provider databases.

```sh
agent-session discover
agent-session discover --from codex --project .
agent-session discover --from claude --project .
agent-session discover --from copilot --project .
agent-session discover --from opencode --project .
agent-session discover --from cursor --project .
agent-session discover --from gemini --project .
agent-session discover --from copilot-cli --project .
agent-session discover --interactive

agent-session import --from codex --session <session-id>
agent-session track --auto
agent-session sync --from codex
agent-session history --project .
agent-session inspect <session-id>
```

Hidden reasoning, thinking blocks, developer/system prompts, Claude `api-request-route` credentials, Codex `base_instructions` and `token_count` rate limits, and raw VS Code tool inputs/outputs/diffs are strictly excluded before persistence or display.

## Hooks & Capture

```sh
# Install new hook configs (never overwrites existing files by default)
agent-session init --hooks codex,claude,copilot,antigravity,cursor,gemini,copilot-cli --yes

# Safely merge only HarnessBaton-owned entries into existing JSON hook configs
agent-session init --hooks claude,gemini --merge --yes

# Remove only HarnessBaton-owned entries (leaves unrelated hooks untouched)
agent-session uninstall --yes

# Stream JSON/JSONL durably per line (or add --batch for one snapshot on large exports)
codex exec --json "Review failing test" | agent-session capture --from codex
agent-session capture --from codex --input ../events.jsonl --prompt "Original goal" --batch
agent-session capture --from opencode --input ../opencode.json
agent-session capture --from copilot --input ../chat.json
```

Recognized test runners include `node --test`, `npm`/`pnpm`/`yarn`/`bun test`, `vitest`, `jest`, `pytest`, `python3 -m pytest`, `uv run pytest`, `cargo test`, `go test`, `dotnet test`, `mvn test`, `gradle test`, and explicit `PASS` script checks.

## Universal v2 Bundles, Encryption & Recovery

- `harnessbaton/1` bundles remain 100% supported and unchanged.
- `export --full` emits `harnessbaton/2` with normalized `conversation.jsonl`, `session.json`, `context.json`, `timeline.jsonl`, `tool-calls.jsonl`, `tool-results.jsonl`, `terminal-history.jsonl`, `tasks.json`, `decisions.md`, `tests.json`, `workspace.json`, patches, `HANDOFF.md`, `CONTEXT.md`, and `checksums.json`.
- Add `--encrypt --passphrase-env VAR` to wrap the archive in `harnessbaton-enc/1` (`scrypt` + `aes-256-gcm`; passphrases are never passed on argv or stored).

```sh
# Export encrypted v2 bundle (PowerShell)
$env:HB_PASS = "replace-with-strong-passphrase"
agent-session export --full --encrypt --passphrase-env HB_PASS --output ../session.enc.zip

# On a clean checkout at the same Git commit
agent-session init --yes
agent-session import ../session.enc.zip --passphrase-env HB_PASS
agent-session restore --full --dry-run
agent-session restore --full --apply --yes

# Or recover into a detached sibling worktree without touching unrelated edits
agent-session restore --full --worktree ../recovered --apply --yes
```

Inspect checkpoints locally without exporting:

```sh
agent-session show --max-events 40
agent-session diff
agent-session compatibility
agent-session compatibility --from codex --to claude
```

## Supported Harnesses & Restoration Strategies (8 Harnesses · 56 Pairs)

| Harness | Discovery | Hooks | CLI `--launch` | Cross-Provider Strategy |
| --- | --- | --- | --- | --- |
| **OpenAI Codex** (CLI & Desktop) | `~/.codex/sessions` (read-only) | `.codex/hooks.json` | Yes | Strategy C — Full context + MCP |
| **Claude Code** | `~/.claude/projects` (read-only) | `.claude/settings.local.json` | Yes | Strategy C — Full context + MCP |
| **OpenCode** (CLI & Desktop) | `opencode session list/export` | Export/CLI | Yes | Strategy A (same-harness) / C (cross-provider) |
| **GitHub Copilot** (VS Code) | `workspaceStorage` + Chat export | `.github/hooks/harnessbaton.json` | Manual IDE | Strategy C — Full context + MCP |
| **Google Antigravity** (IDE & Desktop) | Manual / hooks | `.agents/hooks.json` | Manual IDE | Strategy C — Full context + MCP |
| **Cursor** (IDE & CLI) | `~/.cursor/chats` (read-only) | `.cursor/hooks.json` | Manual IDE/CLI | Strategy C — Full context + MCP |
| **Gemini CLI** | `~/.gemini/tmp/**/chats` (read-only) | `.gemini/settings.json` | Manual CLI | Strategy C — Full context + MCP |
| **GitHub Copilot CLI** | `~/.copilot/session-state` (read-only) | `.github/hooks/harnessbaton-cli.json` | Manual CLI | Strategy C — Full context + MCP |

No harness currently exposes a documented cross-provider native UI import API; HarnessBaton reports `uiVisibleHistory: false` honestly and never modifies private provider databases. See [HARNESS_COMPATIBILITY.md](HARNESS_COMPATIBILITY.md) for all 56 directional pairs and live probe results.

## MCP Server (21 Default Read-Only Tools) & Agent Skill

Run `agent-session mcp` inside an enrolled checkout:

- **Default read-only tools**: `list_harnesses`, `list_sessions`, `get_full_conversation`, `get_conversation_messages`, `get_recent_messages`, `search_conversation` (SQLite FTS5), `get_message_by_id`, `get_related_context`, `get_session_timeline`, `get_original_requirements`, `get_decisions`, `get_pending_tasks`, `get_failed_attempts`, `get_tool_history`, `get_file_history`, `get_test_history`, `get_workspace_status`, `get_session_lineage`, `preview_migration`, `preview_handoff`, `get_session_context`.
- **Opt-in flags**: `--allow-discover` (`discover_sessions`), one-shot `--allow-save` (`save_checkpoint`), one-shot `--allow-export /new/path.zip` (`export_session`).

Copy [`skills/handoff/SKILL.md`](skills/handoff/SKILL.md) with its parent folder into your agent's skills directory for natural-language routing.

## Documentation

- [Documentation site & interactive command builder](https://sonooo.github.io/HarnessBaton/)
- [MIGRATION_GUIDE.md](MIGRATION_GUIDE.md) — step-by-step migration & recovery playbooks
- [ARCHITECTURE.md](ARCHITECTURE.md) — data flow, modules & trust boundaries
- [SESSION_FORMAT_V2.md](SESSION_FORMAT_V2.md) — `harnessbaton/2` & `harnessbaton-enc/1` specification
- [HARNESS_COMPATIBILITY.md](HARNESS_COMPATIBILITY.md) — 20-pair matrix & live probe report
- [SECURITY.md](SECURITY.md) — privacy boundaries, redaction & retention
- [BRD.md](BRD.md) — requirements & scope
- [CHANGELOG.md](CHANGELOG.md) — release history
- [AGENTS.md](AGENTS.md) — contributor guide

## Troubleshooting

- `ExperimentalWarning: SQLite` goes to `stderr` on Node 24.x and does not affect JSON output or exit codes.
- `switch --launch` refuses to overwrite an existing `HANDOFF.md` unless you pass `--replace --yes`.
- `restore` never forces past dirty checkouts or mismatched base commits; use `--worktree ../recovered`.
- Permanently delete local timelines with `agent-session delete LOCAL_ID --yes`.

MIT licensed.
