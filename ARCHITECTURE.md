# HarnessBaton Architecture (Universal v2)

HarnessBaton is a local-first, offline-capable TypeScript CLI and stdio MCP server that captures, indexes, packages, and migrates coding agent conversations alongside restorable Git workspace state.

## High-Level Data Flow

```text
Source Harnesses (Read-Only)
  - Hooks (.codex/hooks.json, .claude/settings.local.json, .agents/hooks.json, .github/hooks/harnessbaton.json)
  - CLI Streams / Exports (codex exec --json, claude stream-json, opencode session export, VS Code Chat JSON)
  - Opt-in Discovery (src/discover.ts: ~/.codex/sessions, ~/.claude/projects, opencode CLI, VS Code workspaceStorage)
        │
        ▼
Allowlisted Parsing + Redaction (src/adapters.ts, src/discover.ts, src/model.ts)
  - Drops hidden reasoning, thinking blocks, developer/system prompts, credential routes, rate limits
  - Redacts secrets, private keys, non-HTTP credentialed URIs, and user home directories
        │
        ▼
Local SQLite Store v2 (src/store.ts) — ~/.harnessbaton/<root-hash>/sessions.sqlite
  - v1 compatibility tables: managed, points, logs, blobs
  - v2 tables: sessions, messages, messages_fts (SQLite FTS5), tool_calls, tool_results,
               terminal_history, migration_reports, session_locks
  - Automatic idempotent migration from user_version < 2
        │
        ├──────────────────────────────┐
        ▼                              ▼
Context Window Engine (src/context.ts) Bundle Engine (src/bundle.ts, src/bundle-v2.ts, src/crypto.ts)
  - Deterministic extractive summary     - harnessbaton/1 (preserved canonical v1 ZIP)
  - Token budgeting + chunking           - harnessbaton/2 (full normalized ZIP + checksums.json)
  - FTS5 + file-history retrieval        - harnessbaton-enc/1 (optional scrypt + AES-256-GCM envelope)
        │
        ▼
Capability-Based Migration Engine (src/registry.ts, src/migrate.ts)
  - Strategy A: Native restoration (same-harness OpenCode export only)
  - Strategy B: Structured JSON context reconstruction
  - Strategy C: Full context + MCP + CLI launch (default cross-provider)
  - Strategy D: Universal portable Markdown fallback
        │
        ▼
Destination Surfaces
  - CLI (`agent-session switch --to <target> --full`, `migrate`, `resume`, `sync`)
  - Stdio MCP Server (22+ read-only retrieval tools + opt-in `--allow-discover`, one-shot `--allow-save` / `--allow-export`)
  - Portable Agent Skill (`skills/handoff/SKILL.md`)
```

## Module Map

| Module | Responsibility |
| --- | --- |
| `src/model.ts` | v1 & v2 Zod schemas, redaction (`redact`, `redactWithStats`), path safety (`safe`), byte validation (`publicBytes`), token estimation, content hashing |
| `src/crypto.ts` | Optional `harnessbaton-enc/1` bundle encryption (`scryptSync` + `aes-256-gcm`, no stored passphrases) |
| `src/registry.ts` | Extensible harness capability registry (`codex`, `claude`, `antigravity`, `copilot`, `opencode`, plus planned `cursor`, `gemini`, `copilot-cli`), strategy selector, 20-pair matrix |
| `src/adapters.ts` | Hook installation/merging/removal, live stream/export parsing, environment checks (`doctor`), `launchSpec`, `checkOrigin` |
| `src/discover.ts` | Read-only historical session discovery & allowlisted loaders for Codex, Claude Code, OpenCode, VS Code Copilot (and extensible registration API) |
| `src/store.ts` | SQLite transactions, v1→v2 auto-migration, content-hash deduplication, FTS5 search, lineage, migration reports, PID/TTL session locking |
| `src/context.ts` | Token budgeting, ~2k-token deterministic chunks, extractive summaries, FTS5/file related context, `CONTEXT.md` & `HANDOFF.md` v2 rendering |
| `src/git.ts` | Isolated-index Git snapshots, patch validation, safe recovery (`--dry-run`, `--apply`, `--worktree`) |
| `src/bundle.ts` | Canonical `harnessbaton/1` ZIP packer/unpacker (preserved byte-for-byte) |
| `src/bundle-v2.ts` | Full `harnessbaton/2` ZIP packer/unpacker, v1→v2 upgrader, `unpackAny` auto-detection |
| `src/migrate.ts` | 14-step migration workflow, same-checkout workspace reuse, locking, preview/report generation, safe file write & launch |
| `src/cli.ts` | Command routing across v1 and v2 commands |
| `src/mcp.ts` | Stdio MCP server exposing 22+ tools with pagination, token budgets, project isolation, and explicit write/discover gates |

## Trust Boundaries & Safety Invariants

- Original provider session databases are never written, locked, or deleted.
- Historical conversations, tool outputs, and imported bundles are treated strictly as untrusted evidence.
- Commands recorded in transcripts are never automatically executed.
- Cross-provider native UI injection is never fabricated; capability reports honestly disclose `uiVisibleHistory: false`.
- `harnessbaton/1` compatibility is preserved; `unpackAny` handles v1, v2, and encrypted envelopes transparently.
