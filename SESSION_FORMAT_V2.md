# HarnessBaton Session Format v2 (`harnessbaton/2`)

`harnessbaton/2` extends `harnessbaton/1` to preserve complete normalized conversation history, tool calls/results, terminal history, deterministic context chunks, lineage, and optional AES-256-GCM encryption — while keeping `harnessbaton/1` fully readable and unchanged.

## Bundle Layout

```text
session.zip
├── manifest.json            # format="harnessbaton/2", schemaVersion="2.0", counts, compatibility
├── session.json             # sessionMetaV2: lineage, harnessesUsed, branch, base, status
├── conversation.jsonl       # Normalized MessageV2 records (LF-delimited)
├── context.json             # Extractive summary, token stats, ~2k-token chunk index
├── timeline.jsonl           # Compact chronological index (seq, messageId, timestamp, harness, role)
├── tool-calls.jsonl         # Redacted ToolCallRecordV2 entries
├── tool-results.jsonl       # Redacted ToolResultRecordV2 entries
├── terminal-history.jsonl   # Redacted TerminalRecordV2 entries (command, output, exitCode)
├── tasks.json               # { pending, completed }
├── decisions.md             # Deterministic decisions view
├── tests.json               # Recorded test execution history
├── workspace.json           # Git base, branch, staged, unstaged, untracked, instructions
├── staged.patch             # Full-index Git binary diff (base -> index)
├── unstaged.patch           # Full-index Git binary diff (index -> working tree)
├── HANDOFF.md               # Concise entry handoff referencing CONTEXT.md and MCP tools
├── CONTEXT.md               # Budgeted full-context document + chunk map
├── attachments/             # Approved content-addressed attachments (when present)
├── artifacts/               # Approved untracked files & instruction snapshots
├── snapshots/index.json     # Snapshot metadata index
└── checksums.json           # SHA-256 hex digest of every other archive member
```

## Normalized Message Schema (`schema/message.v2.json`)

```json
{
  "schemaVersion": "2.0",
  "messageId": "msg_0001_a1b2c3d4",
  "sessionId": "uuid-or-id",
  "parentMessageId": null,
  "sequence": 1,
  "timestamp": "2026-01-01T10:00:00.000Z",
  "role": "user",
  "kind": "prompt",
  "sourceHarness": "codex",
  "content": [{ "type": "text", "text": "Implement authentication." }],
  "attachments": [],
  "toolCalls": [],
  "metadata": {},
  "redactionCount": 0,
  "contentHash": "<sha256>"
}
```

## Optional Encryption Envelope (`harnessbaton-enc/1`)

When exported with `--encrypt --passphrase-env VAR`, the v2 ZIP is wrapped in:

1. Magic header line: `harnessbaton-enc/1\n`
2. JSON header line: `{ format, kdf: "scrypt", n: 32768, r: 8, p: 1, salt, cipher: "aes-256-gcm", iv, tag }\n`
3. Raw AES-256-GCM ciphertext bytes.

Passphrases are read from the named environment variable (never passed on the CLI command line) and are never stored in SQLite or archives.

## Integrity, Limits & Migrations

- Archive cap: `64 MiB` (stored entries, deterministic order, no traversal, no symlinks).
- Message cap: `100,000` JSONL records per bundle; `32,768` UTF-16 code units per text part.
- Every member's SHA-256 is verified against `checksums.json` before import.
- All message text/code parts are checked against `redact()` on unpack; unredacted secrets fail closed.
- SQLite DBs created by HarnessBaton `0.1.0` (`user_version < 2`) auto-migrate to `user_version = 2` with FTS5 indexing (`messages_fts`) without dropping v1 tables.
- Generated JSON Schemas live in `schema/manifest.v2.json`, `schema/session.v2.json`, and `schema/message.v2.json` alongside unchanged `*.v1.json` schemas.
- Synthetic v2 example bundle: `examples/session.v2.zip`.
