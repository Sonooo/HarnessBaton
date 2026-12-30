# Changelog

## 0.1.0 — Unreleased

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
