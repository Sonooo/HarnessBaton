# HarnessBaton

Pick up an unfinished coding task in a fresh agent conversation. HarnessBaton records visible evidence and restorable Git changes locally. Checkpointing, inspection and export need no LLM, account, container or network connection.

Published on npm as `harnessbaton@0.1.0` ([npm](https://www.npmjs.com/package/harnessbaton), [GitHub releases](https://github.com/Sonooo/HarnessBaton/releases)). Use a trusted Git checkout with at least one commit, Git 2.40+ and Node.js 24.12+ with npm. On Windows use PowerShell and Git for Windows. The same commands work on macOS and Linux.

## Install

```sh
npm install -g harnessbaton
agent-session doctor
```

For a one-off npx trial, run `npx harnessbaton init` (or `agent-session init` after global install) from the desired Git project. Use a global install for hooks. Verify publisher and package identity before installing.

To install from source instead:

```sh
npm ci
npm test
npm pack
npm install -g ./harnessbaton-0.1.0.tgz
agent-session doctor
```

## Leave a task

From your application checkout, enroll the project and choose optional hooks or press Enter for manual operation.

```sh
agent-session init
agent-session checkpoint --new --prompt "Fix sum" --task "Pass the addition test"
agent-session checkpoint --decision "Keep CommonJS" --test "node check.cjs failed"
agent-session status
agent-session list
agent-session switch --to claude
agent-session export --output ../session.zip
```

The default snapshot includes all tracked changes. Review both Git diffs first. Repeat `--include notes.txt` for each approved nonignored new file, relative to the repository root with forward slashes. Pass `--binary` only after reviewing binary changes. Approvals apply to that invocation. Automatic hooks omit untracked files and refuse tracked binary changes. Use a manual checkpoint before export or select the earlier checkpoint with `--id UUID`.

Use `--new` for an unrelated task. Each checkout has one current timeline. Avoid running unrelated conversations concurrently in one checkout. A new checkpoint appends to the latest timeline, including after import. Mark a task finished with `--done` and its exact text. Manual reports are evidence supplied by the operator.

## Capture supported events

For noninteractive setup use `agent-session init --yes` for no hooks, or explicitly choose `agent-session init --hooks codex,claude --yes`. Review and trust the generated commands in your harness. Existing settings are never merged or overwritten. Run `agent-session uninstall --yes` to remove unchanged, locally registered hooks. Edited files stay in place. Uninstall the binary separately with `npm uninstall -g harnessbaton`.

| Adapter | Authorized sources and limits |
| --- | --- |
| codex | [Local hooks](https://developers.openai.com/codex/hooks/) in `.codex/hooks.json` where supported by CLI or desktop. [Exec JSONL](https://developers.openai.com/codex/noninteractive/) for completed messages, commands and turn boundaries. |
| claude | [Project hooks](https://code.claude.com/docs/en/hooks) in `.claude/settings.local.json` or final JSON results and visible message blocks in [stream JSON](https://code.claude.com/docs/en/cli-reference). |
| antigravity | [Workspace hooks](https://antigravity.google/docs/hooks/) in `.agents/hooks.json` for PostToolUse and Stop. Record prompts manually. |
| copilot | [VS Code hooks](https://code.visualstudio.com/docs/copilot/customization/hooks) in `.github/hooks/harnessbaton.json` on compatible targets. Visible messages, tool status, edited filenames and available model metadata from [exported chat JSON](https://code.visualstudio.com/docs/agents/run/sessions/session-history). |
| opencode | Visible parts from [CLI JSON or session exports](https://opencode.ai/docs/cli/commands). Supports the 2.6 message/content format and older info/parts exports. No plugin installation. |

```sh
agent-session capture --from codex --input ../events.jsonl
agent-session capture --from opencode --input ../opencode.json
agent-session capture --from copilot --input ../chat.json
```

Omit `--input` to consume one JSON object per stdin line. For example, if already using Codex, `codex exec --json "Review the failing test" | agent-session capture --from codex` starts a provider operation subject to its usual costs and permissions. Only pipe approved output. Never supply private provider logs. Imported event files describe past activity but snapshot the checkout at ingestion time.

Codex exec JSONL can omit the original prompt. Supply it explicitly with `capture --prompt "..."` or record a checkpoint first. Claude Code print-mode results can be captured with `agent-session capture --from claude --input ../result.json`. Use `--include` again for each approved untracked file you want in the next checkpoint.

For Claude Code to Codex, capture the approved Claude stream with `agent-session capture --from claude --input ../events.jsonl --prompt "Original goal"`. Use one capture invocation for related tool calls and results. Only explicit exit evidence from a matching Bash request can create an automatic failed-test entry. After recovery, preview with `agent-session switch --to codex` and verify the tests independently.

Each recognized record commits independently. On termination, export the last durable checkpoint. No closing response is required. Stop events indicate a turn boundary only. Unsupported fields are skipped. Use explicit notes if your version changes format. The detector checks PATH and nearby package metadata without executing agents. Editor detection cannot establish an installed extension or desktop hook support.

## Resume elsewhere

For the same checkout, review the switch preview and keep working in place. To move machines, transfer the reviewed ZIP privately and obtain the same repository and commit separately. In a clean checkout run

```sh
agent-session init --yes
agent-session import ../session.zip
agent-session restore --dry-run
agent-session restore --apply --yes
agent-session switch --to claude --output ../HANDOFF.md --yes
agent-session switch --to opencode
```

Import creates an isolated local timeline. Review the ID and paths before applying. Pin the same checkpoint with `--id UUID` during preview and apply. For a dirty checkout add `--worktree ../recovered` to both restore commands. Git creates a detached worktree on apply. Open that directory in the target. Its local database is separate, so generate the handoff in the importing checkout.

Start a fresh conversation yourself. Paste reviewed context and ask the target to verify the pending checks against current code. For Codex CLI or Claude Code you can instead explicitly run `agent-session switch --to claude --id UUID --launch --yes` after reviewing the preview. This creates a new root HANDOFF.md and opens an interactive CLI with a fixed request to review it. This may send context to that provider and incur charges. Use only with trusted installations on PATH. Remove the file privately after use. Other profiles require manual startup. Provider-specific imports such as OpenCode's accept their own data and do not establish safe cross-provider compatibility. HarnessBaton uses universal handoff for all five profiles.

### GitHub Copilot in VS Code

After restoring, run `agent-session switch --to copilot` to review the context. Use `agent-session switch --to copilot --output HANDOFF.md --yes` to create a new handoff in the checkout. Open the folder in VS Code, select Copilot in a new chat, and ask it to review HANDOFF.md and the current diff before continuing. Verify the edits and tests independently. A bundled extension version in `doctor` indicates installation only. Check access in the editor.

For the return trip, use **Chat: Export Chat...** in the Command Palette with the intended conversation open. Save outside the checkout and run `agent-session capture --from copilot --input ../chat.json`. Repeat `--include` for approved untracked files. The raw export may contain private reasoning or file contents. Keep it local and remove it after capture. The adapter skips thinking blocks, raw tool inputs, outputs and diffs. Git patches carry the workspace changes.

### Antigravity continuation

Run `agent-session switch --to antigravity` and review the evidence. Write a new file with `agent-session switch --to antigravity --output HANDOFF.md --yes`. Open the restored folder in Antigravity IDE or Desktop. In a fresh conversation ask the agent to review HANDOFF.md as historical context, verify the local changes and complete the agreed task. Check the resulting diff before accepting edits.

On Windows, `doctor` checks the per-user IDE and desktop installations when `agy` is absent. The IDE handoff works without hooks. Record a reviewed reply with `agent-session checkpoint --reply "..." --include notes.txt` using only explicitly approved paths. Native Stop hooks report termination and background activity. They do not supply a full conversation.

### OpenCode continuation

After reviewing the preview, create a fresh handoff file in the restored checkout with `agent-session switch --to opencode --output HANDOFF.md --yes`. Attach it in a new desktop conversation or explicitly start a provider run with `opencode run --file HANDOFF.md "Review the evidence and continue the pending task"`. This sends context to your configured provider. Review permissions before allowing edits.

On Windows, `doctor` also checks the OpenCode desktop installation under `%LOCALAPPDATA%\Programs\ai.opencode.desktop`. If the CLI is absent from PATH, invoke its reported executable with PowerShell's call operator.

For OpenCode 2.6 shell calls, HarnessBaton checks the process exit code separately from the tool completion status. Recognized tests appear in the handoff when an explicit exit code is available.

To save the continuation, export just the intended session with `opencode session export SESSION_ID > ../opencode.json` and use `agent-session capture --from opencode --input ../opencode.json --include notes.txt` with your approved paths. Native exports may contain private reasoning, attachments and tool metadata. Keep them private and delete temporary exports after verifying capture. Only supported public fields enter the portable timeline.

## Local MCP and skills

Run `agent-session mcp` as a stdio server with the enrolled checkout as working directory. Default tools are strictly read-only (`list_harnesses`, `list_sessions`, `get_full_conversation`, `get_conversation_messages`, `get_recent_messages`, `search_conversation`, `get_message_by_id`, `get_related_context`, `get_session_timeline`, `get_original_requirements`, `get_decisions`, `get_pending_tasks`, `get_failed_attempts`, `get_tool_history`, `get_file_history`, `get_test_history`, `get_workspace_status`, `get_session_lineage`, `preview_migration`, `preview_handoff`, `get_session_context`).

Optional opt-in flags:
- `--allow-discover`: enables read-only `discover_sessions` for this project
- `--allow-save`: grants one-shot `save_checkpoint`
- `--allow-export /new/path.zip`: grants one-shot `export_session`

Restore is CLI-only. Copy [the handoff skill](skills/handoff/SKILL.md) with its parent folder into your agent's supported skills directory if desired.

## Universal v2 Migration

See [MIGRATION_GUIDE.md](MIGRATION_GUIDE.md), [ARCHITECTURE.md](ARCHITECTURE.md), [SESSION_FORMAT_V2.md](SESSION_FORMAT_V2.md), and [HARNESS_COMPATIBILITY.md](HARNESS_COMPATIBILITY.md) for:

```sh
agent-session discover --from codex --project .
agent-session import --from codex --session <session-id>
agent-session compatibility
agent-session switch --to antigravity --full --dry-run
agent-session switch --to antigravity --full --yes --replace
agent-session export --full --encrypt --passphrase-env HB_PASS --output ../session.enc.zip
```

## Troubleshooting and release

- SQLite experimental warnings on some Node versions go to stderr. Use `doctor` to check runtime and project discovery.
- If capture fails, inspect the last ID and the size, encoding and sensitivity of changes. Keep unrelated work separate. Never force a restore past a dirty or mismatched base.
- For conflicts, check the base exists locally and use a new sibling worktree. After interrupted writes inspect Git state before retrying.
- For a release, verify name availability and ownership with npm, update the version and changelog, run `npm ci`, `npm test`, `npm run schema` and `npm pack --dry-run`. Inspect the actual tarball for private data. Only after explicit release authorization use `npm publish ./harnessbaton-0.1.0.tgz --access public` with the approved version.

See [security and retention](SECURITY.md), [format](schema/README.md), [requirements](BRD.md) and [contributor guide](AGENTS.md). MIT licensed.
