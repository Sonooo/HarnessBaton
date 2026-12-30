# HarnessBaton Migration Guide

## Quick Start: One-Command Switch

From an enrolled Git repository (`agent-session init`):

```powershell
# Preview migration without modifying files
agent-session switch --to antigravity --full --dry-run

# Prepare HANDOFF.md + CONTEXT.md and record lineage
agent-session switch --to antigravity --full --yes --replace

# Switch and launch CLI where supported (codex, claude, opencode)
agent-session switch --to claude --full --launch --yes --replace
```

## Discovering Pre-Existing Sessions

HarnessBaton can inspect authorized, documented local session stores **read-only** without modifying original provider databases:

```powershell
agent-session discover
agent-session discover --from codex --project .
agent-session discover --from claude --project .
agent-session discover --from opencode --project .
agent-session discover --from copilot --project .
agent-session discover --interactive

# Import a specific discovered session into HarnessBaton v2 + FTS5
agent-session import --from codex --session <session-id>

# Or auto-track the latest discovered session for the current repo
agent-session track --auto
```

## Inspecting History & Compatibility

```powershell
agent-session compatibility
agent-session compatibility --from codex --to antigravity
agent-session history --project .
agent-session inspect <session-id>
agent-session show --max-events 40
agent-session diff
```

## Cross-Harness Continuation Workflows

| Destination | Strategy | How to Continue |
| --- | --- | --- |
| **Codex CLI / Desktop** | C (Full context + MCP + CLI launch) | Run `agent-session switch --to codex --full --launch --yes --replace`, or open Codex Desktop in the folder and ask it to review `HANDOFF.md` & `CONTEXT.md`. |
| **Claude Code** | C (Full context + MCP + CLI launch) | Run `agent-session switch --to claude --full --launch --yes --replace`. Configure MCP server (`agent-session mcp`) to retrieve older messages via FTS5. |
| **Antigravity IDE / Desktop** | C (Full context + MCP) | Run `agent-session switch --to antigravity --full --yes --replace`. Open the folder in Antigravity IDE and reference `HANDOFF.md` / `CONTEXT.md` (and MCP tools if configured). |
| **OpenCode** | A (same-harness) / C (cross-provider + CLI launch) | Run `agent-session switch --to opencode --full --launch --yes --replace` (invokes `opencode run --file HANDOFF.md`). |
| **GitHub Copilot (VS Code)** | C (Full context + MCP) | Run `agent-session switch --to copilot --full --yes --replace`. Open folder in VS Code, start a new Copilot Chat, and attach `HANDOFF.md` / `CONTEXT.md`. |

## Encrypted Export & Machine Transfer

```powershell
# Export full v2 encrypted bundle (passphrase via environment variable)
$env:HB_PASS = "replace-with-strong-passphrase"
agent-session export --full --encrypt --passphrase-env HB_PASS --output ..\session.enc.zip

# On the destination machine (clean checkout at matching Git commit)
agent-session init --yes
agent-session import ..\session.enc.zip --passphrase-env HB_PASS
agent-session restore --full --dry-run
agent-session restore --full --apply --yes
```

## Same-Checkout vs Clean Checkout

- **Same checkout**: `switch --full` detects that `HEAD` already matches the snapshot base and reuses existing workspace changes without needlessly re-applying patches.
- **Dirty checkout recovery**: use `agent-session restore --worktree ..\recovered --apply --yes` to keep unrelated local edits untouched.
- **Multi-hop continuity**: sequential switches (`Codex -> Claude -> Antigravity -> OpenCode -> Copilot -> Codex`) append to one session lineage while deduplicating messages by content hash.

## MCP Retrieval (Avoids Blowing Context Window)

Run `agent-session mcp` inside the enrolled checkout. Default tools are strictly read-only (`list_harnesses`, `list_sessions`, `get_full_conversation`, `get_conversation_messages`, `get_recent_messages`, `search_conversation`, `get_message_by_id`, `get_related_context`, `get_session_timeline`, `get_original_requirements`, `get_decisions`, `get_pending_tasks`, `get_failed_attempts`, `get_tool_history`, `get_file_history`, `get_test_history`, `get_workspace_status`, `get_session_lineage`, `preview_migration`, `preview_handoff`, `get_session_context`).

Optional opt-in flags:
- `--allow-discover`: enables read-only `discover_sessions`
- `--allow-save`: grants one-shot `save_checkpoint`
- `--allow-export /new/path.zip`: grants one-shot `export_session`
