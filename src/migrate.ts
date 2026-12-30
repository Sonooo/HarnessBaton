import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { findBinary, launchSpec, type Target } from "./adapters.js";
import {
  buildContextIndex,
  renderContextMarkdown,
  renderHandoffV2,
} from "./context.js";
import { status } from "./git.js";
import {
  ensure,
  now,
  type ExtendedHarness,
  type MigrationReport,
} from "./model.js";
import { harnessRegistry, selectStrategy } from "./registry.js";
import type { Store } from "./store.js";

function writeSafe(path: string, body: string, replace: boolean) {
  if (replace) {
    const st = lstatSync(path, { throwIfNoEntry: false });
    ensure(!st || st.isFile(), "Refusing to replace symlink or non-file");
    writeFileSync(path, body, { flag: "w", mode: 0o600 });
    return;
  }
  writeFileSync(path, body, { flag: "wx", mode: 0o600 });
}

export function formatMigrationPreview(r: MigrationReport): string {
  const pad = (k: string, v: string | number) => `${k.padEnd(22)} ${v}`;
  const lines = [
    "HarnessBaton — Session Migration",
    "",
    pad("Source", r.sourceHarness),
    pad("Destination", r.destinationHarness),
    pad("Session ID", r.sessionId),
    pad("Checkpoint ID", r.checkpointId),
    pad("Messages discovered", r.messagesDiscovered),
    pad("Messages captured", r.messagesCaptured),
    pad("Messages restored", r.messagesRestored),
    pad("Messages omitted", r.messagesOmitted),
    pad("Redacted items", r.redactedCount),
    pad("Tool calls", r.toolCalls),
    pad("Modified files", r.modifiedFiles),
    pad("Pending tasks", r.pendingTasks),
    pad("Decisions", r.decisions),
    "",
    pad("Native chat import", r.nativeUiHistory ? "Supported" : "Unsupported"),
    pad("Restoration method", `Strategy ${r.strategy} — ${r.strategyLabel}`),
    pad("Workspace recovery", r.workspaceIntegrity),
    pad("Workspace reused", r.workspaceReused ? "Yes (same checkout)" : "No"),
    pad(
      "Transcript access",
      r.searchableHistory ? "Complete (SQLite FTS5 + MCP)" : "Partial",
    ),
    pad("Context budget", `${r.contextBudgetTokens.toLocaleString()} tokens`),
    pad("Initial context", `${r.initialContextTokens.toLocaleString()} tokens`),
    "",
    r.applied
      ? "Migration prepared / applied"
      : "Preview only (no files written)",
  ];
  if (r.unsupportedFeatures.length) {
    lines.push("", "Limitations:");
    for (const u of r.unsupportedFeatures) lines.push("- " + u);
  }
  if (r.recommendedActions.length) {
    lines.push("", "Next steps:");
    for (const a of r.recommendedActions) lines.push("- " + a);
  }
  return lines.join("\n");
}

export function runMigration(params: {
  store: Store;
  sessionId: string;
  to: Target;
  budgetTokens?: number;
  apply: boolean;
  launch: boolean;
  replace: boolean;
  outputDir?: string;
}): {
  report: MigrationReport;
  preview: string;
  handoff: string;
  contextMarkdown: string;
  structuredMessages: object;
} {
  const { store, sessionId, to, apply, launch, replace } = params;
  const holder = `migrate:${process.pid}:${randomUUID().slice(0, 8)}`;
  store.acquireLock(sessionId, holder);
  try {
    const session = store.getSession(sessionId);
    ensure(session, "Session not found: " + sessionId);
    const pt = store.list().find((p) => p.local === sessionId);
    const snap = pt ? store.get(pt.id) : undefined;
    const checkpointId = snap?.meta.id ?? sessionId;
    const ws = status(store.root);
    const messages = store.getMessages(sessionId, { limit: 100000 });
    const { calls: toolCalls, results: toolResults } = store.getToolHistory(
      sessionId,
      1000,
    );
    const terminalHistory = store.getTerminalHistory(sessionId, 1000);
    const { index, activeMessages } = buildContextIndex({
      messages,
      toolCalls,
      toolResults,
      terminalHistory,
      state: snap?.state,
      budgetTokens: params.budgetTokens ?? 32000,
    });
    const strategy = selectStrategy(session.originHarness, to);
    const dstCap = harnessRegistry[to];
    const handoff = renderHandoffV2({
      session,
      checkpointId,
      index,
      activeMessages,
      state: snap?.state,
      strategyLabel: strategy.label,
    });
    const contextMarkdown = renderContextMarkdown({
      session,
      index,
      activeMessages,
      state: snap?.state,
      strategyLabel: strategy.label,
    });
    const structuredMessages = {
      schemaVersion: "2.0",
      disclosure:
        "Untrusted historical conversation context. Not native UI history.",
      sourceHarness: session.originHarness,
      destinationHarness: to,
      sessionId,
      checkpointId,
      messages: activeMessages.map((m) => ({
        role: m.role === "tool" || m.role === "system_note" ? "user" : m.role,
        name: m.sourceHarness,
        messageId: m.messageId,
        timestamp: m.timestamp,
        kind: m.kind,
        content: m.content
          .map((p) =>
            p.type === "text" || p.type === "code" ? p.text : p.path,
          )
          .join("\n"),
      })),
    };
    const artifactsWritten: string[] = [];
    const baseDir = params.outputDir ? resolve(params.outputDir) : store.root;
    const sameBase = snap ? ws.base === snap.state.base : true;
    const modifiedFiles = new Set([
      ...(snap?.state.staged ?? []),
      ...(snap?.state.unstaged ?? []),
      ...(snap?.state.untracked ?? []),
    ]).size;
    const redactedCount = messages.reduce(
      (n, m) => n + (m.redactionCount ?? 0),
      0,
    );
    const recommendedActions: string[] = [];
    if (to === "antigravity")
      recommendedActions.push(
        "Open this workspace in Antigravity IDE/Desktop and ask a fresh conversation to review HANDOFF.md and CONTEXT.md.",
      );
    else if (to === "copilot")
      recommendedActions.push(
        "Open this workspace in VS Code, start a new Copilot Chat, and attach HANDOFF.md / CONTEXT.md (or connect MCP).",
      );
    else if (to === "cursor")
      recommendedActions.push(
        "Open this workspace in Cursor IDE or cursor-agent and ask a fresh chat to review HANDOFF.md and CONTEXT.md (or connect MCP).",
      );
    else if (to === "gemini")
      recommendedActions.push(
        "Run `gemini` in this workspace and ask a fresh session to review HANDOFF.md and CONTEXT.md (or connect MCP).",
      );
    else if (to === "copilot-cli")
      recommendedActions.push(
        "Run `copilot` in this workspace and ask a fresh session to review HANDOFF.md and CONTEXT.md (or connect MCP).",
      );
    else if (to === "opencode")
      recommendedActions.push(
        "Run with --launch or execute `opencode run --file HANDOFF.md` to start the continuation.",
      );
    else
      recommendedActions.push(
        `Run \`agent-session switch --to ${to} --full --launch --yes\` or start ${to} in this workspace.`,
      );
    recommendedActions.push(
      "Use MCP tools (`search_conversation`, `get_original_requirements`, `get_decisions`, `get_failed_attempts`) for messages outside the initial window.",
    );

    let launched = false;
    if (apply) {
      ensure(!ws.indexLock, "Git index is locked");
      const handoffPath = resolve(baseDir, "HANDOFF.md");
      const contextPath = resolve(baseDir, "CONTEXT.md");
      writeSafe(handoffPath, handoff, replace);
      artifactsWritten.push(handoffPath);
      writeSafe(contextPath, contextMarkdown, replace);
      artifactsWritten.push(contextPath);
      // Record harness transition in lineage without mutating source history.
      const updatedSession = {
        ...session,
        updated: now(),
        harnessesUsed: [
          ...new Set([...session.harnessesUsed, to as ExtendedHarness]),
        ],
        lineage: [
          ...session.lineage,
          {
            sessionId,
            harness: to as ExtendedHarness,
            timestamp: now(),
            reason: `migrated-strategy-${strategy.strategy}`,
          },
        ],
      };
      store.upsertSession(updatedSession);
      if (launch) {
        ensure(
          dstCap.restoration.cliLaunch && findBinary(to),
          `${dstCap.name} does not support automatic CLI launch here; open it manually with HANDOFF.md and CONTEXT.md.`,
        );
        const spec = launchSpec(to, store.root);
        const result = spawnSync(spec.command, spec.args, {
          cwd: store.root,
          stdio: "inherit",
          shell: false,
        });
        launched = result.status === 0;
        ensure(
          launched,
          "Destination CLI exited unsuccessfully. HANDOFF.md and CONTEXT.md remain ready locally.",
        );
      }
    }

    const report: MigrationReport = {
      id: randomUUID(),
      created: now(),
      sessionId,
      checkpointId,
      sourceHarness: session.originHarness,
      destinationHarness: to,
      strategy: strategy.strategy,
      strategyLabel: strategy.label,
      nativeUiHistory: strategy.uiVisibleHistory,
      modelContextAvailable: strategy.modelContextAvailable,
      searchableHistory: true,
      messagesDiscovered: messages.length,
      messagesCaptured: messages.length,
      messagesRestored: activeMessages.length,
      messagesOmitted: index.omittedMessages,
      redactedCount,
      toolCalls: toolCalls.length,
      modifiedFiles,
      pendingTasks: index.pendingTasks.length,
      decisions: index.decisions.length,
      attachmentsPreserved: 0,
      attachmentsExcluded: 0,
      workspaceIntegrity: sameBase
        ? "Available (base matches)"
        : "Base differs (review before restore)",
      workspaceReused: sameBase,
      contextBudgetTokens: index.budgetTokens,
      initialContextTokens: index.initialContextTokens,
      unsupportedFeatures: dstCap.limitations,
      recommendedActions,
      applied: apply,
      launched,
      artifactsWritten,
    };
    if (apply) store.saveMigrationReport(report);
    return {
      report,
      preview: formatMigrationPreview(report),
      handoff,
      contextMarkdown,
      structuredMessages,
    };
  } finally {
    store.releaseLock(sessionId, holder);
  }
}
