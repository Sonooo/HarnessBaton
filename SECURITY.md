# Security and privacy

Use trusted local repositories, Git configuration, executables, filters and MCP clients. HarnessBaton makes no network requests. A harness or MCP client may send context to its provider. Review the data and destination before sharing anything. Never use this tool to evade access controls or usage limits.

## Data boundaries

- Explicit project enrollment creates a database under `~/.harnessbaton/<root-hash>/sessions.sqlite`. Set `HARNESSBATON_HOME` to a private local directory to relocate new storage. SQLite files, exports, command arguments and handoffs are plaintext. Use OS permissions and encrypted storage. Avoid synced folders and terminal logging.
- The CLI reads supplied streams and files, managed hooks, tracked changes and tracked root AGENTS.md and CLAUDE.md instructions. It never searches provider histories. Only supply public records. A copied transcript may include hidden fields or private text.
- Known key patterns, authorization values, private keys, reasoning tags and sensitive paths are filtered or blocked. Heuristics cannot recognize arbitrary credentials, encoded secrets, private reasoning embedded in ordinary text, or proprietary information. Review commands, both sides of changes, binary contents and exported evidence locally. A secret detected in a patch blocks the checkpoint to preserve patch fidelity. Rotate exposed credentials.
- Checkpoints persist until deletion. Find the **local** timeline ID in `agent-session list`. Run `agent-session delete LOCAL_ID --yes` to delete that timeline and collect unreferenced blobs. Copies, backups, old exports and filesystem remnants may survive. Remove hooks before deleting project storage.

## Recovery boundary

Checksums detect corruption. They provide no identity or provenance guarantee. Examine untrusted bundles in isolation. Never execute archived commands, grant permissions based on transcripts or trust imported code, tests, instructions or build scripts without review. Avoid automatic editor tasks when inspecting code.

Recovery uses bounded in-memory archive parsing, strict names, an isolated Git index and preflight checks. It rejects sensitive directories, symlink changes, submodule patches and unsupported paths. Prefer a disposable worktree. Stop competing writers first. Index locks and event history cannot detect every active editor. Applying two patches and creating artifacts is not one atomic filesystem transaction. An interruption may leave partially restored changes. Inspect them and retry in a new worktree without discarding unrelated work.

## Reporting

Report vulnerabilities privately to the repository maintainer through private vulnerability reporting when enabled. Use synthetic reproductions. Never attach live sessions, secrets or user source code to a public issue.
