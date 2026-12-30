import type { ExtendedHarness, MigrationStrategy } from "./model.js";

export type HarnessCapability = {
  id: ExtendedHarness;
  name: string;
  status: "supported" | "planned";
  surfaces: string[];
  discovery: {
    supported: boolean;
    mode:
      | "local-jsonl"
      | "official-cli"
      | "workspace-storage"
      | "manual-only"
      | "planned";
    notes: string;
  };
  capture: {
    hooks: boolean;
    streamJson: boolean;
    sessionExport: boolean;
    notes: string;
  };
  restoration: {
    nativeSameHarness: boolean;
    nativeCrossProvider: boolean;
    structuredMessagesFile: boolean;
    fullContextMcp: boolean;
    markdownFallback: boolean;
    cliLaunch: boolean;
    maxCrossProviderStrategy: MigrationStrategy;
    uiVisibleHistoryCrossProvider: boolean;
    modelContextCrossProvider: boolean;
    notes: string;
  };
  limitations: string[];
  officialDocs: string[];
};

export const STRATEGY_LABELS: Record<MigrationStrategy, string> = {
  A: "Native conversation restoration",
  B: "Structured conversation reconstruction",
  C: "Full context + MCP continuation",
  D: "Universal portable Markdown handoff",
};

export const PRIMARY_HARNESSES: ExtendedHarness[] = [
  "codex",
  "claude",
  "antigravity",
  "copilot",
  "opencode",
  "cursor",
  "gemini",
  "copilot-cli",
];

export const harnessRegistry: Record<
  Exclude<ExtendedHarness, "manual">,
  HarnessCapability
> = {
  codex: {
    id: "codex",
    name: "OpenAI Codex CLI & Desktop",
    status: "supported",
    surfaces: ["CLI", "Desktop"],
    discovery: {
      supported: true,
      mode: "local-jsonl",
      notes:
        "Read-only scan of ~/.codex/sessions/YYYY/MM/DD/*.jsonl ($CODEX_HOME/sessions).",
    },
    capture: {
      hooks: true,
      streamJson: true,
      sessionExport: true,
      notes:
        ".codex/hooks.json, codex exec --json, and rollout JSONL allowlisted parsing.",
    },
    restoration: {
      nativeSameHarness: true,
      nativeCrossProvider: false,
      structuredMessagesFile: true,
      fullContextMcp: true,
      markdownFallback: true,
      cliLaunch: true,
      maxCrossProviderStrategy: "C",
      uiVisibleHistoryCrossProvider: false,
      modelContextCrossProvider: true,
      notes:
        "codex resume handles Codex's own rollouts only; cross-provider uses Full context + MCP + launch.",
    },
    limitations: [
      "No documented cross-provider native import contract.",
      "Reasoning blocks, encrypted_content, token_count rate_limits, and base_instructions are excluded.",
      "Desktop threads require opening the workspace and referencing CONTEXT.md/HANDOFF.md or MCP.",
    ],
    officialDocs: [
      "https://developers.openai.com/codex/hooks/",
      "https://developers.openai.com/codex/noninteractive/",
    ],
  },
  claude: {
    id: "claude",
    name: "Claude Code",
    status: "supported",
    surfaces: ["CLI"],
    discovery: {
      supported: true,
      mode: "local-jsonl",
      notes:
        "Read-only scan of ~/.claude/projects/<project-slug>/*.jsonl with strict allowlist.",
    },
    capture: {
      hooks: true,
      streamJson: true,
      sessionExport: true,
      notes:
        ".claude/settings.local.json hooks, print/stream JSON, and project JSONL discovery.",
    },
    restoration: {
      nativeSameHarness: true,
      nativeCrossProvider: false,
      structuredMessagesFile: true,
      fullContextMcp: true,
      markdownFallback: true,
      cliLaunch: true,
      maxCrossProviderStrategy: "C",
      uiVisibleHistoryCrossProvider: false,
      modelContextCrossProvider: true,
      notes:
        "claude --resume restores Claude's own sessions; cross-provider uses Full context + MCP + launch.",
    },
    limitations: [
      "No documented cross-provider native UI session import contract.",
      "Thinking blocks, signatures, api-request-route credential metadata, and cost-state blobs are excluded.",
    ],
    officialDocs: [
      "https://code.claude.com/docs/en/hooks",
      "https://code.claude.com/docs/en/cli-reference",
    ],
  },
  antigravity: {
    id: "antigravity",
    name: "Google Antigravity IDE & Desktop",
    status: "supported",
    surfaces: ["IDE", "Desktop", "CLI (agy if installed)"],
    discovery: {
      supported: false,
      mode: "manual-only",
      notes:
        "No documented public session-list CLI on IDE/Desktop; uses workspace hooks and authorized captures.",
    },
    capture: {
      hooks: true,
      streamJson: false,
      sessionExport: false,
      notes:
        ".agents/hooks.json (PostToolUse, Stop) plus manual checkpoints/notes.",
    },
    restoration: {
      nativeSameHarness: false,
      nativeCrossProvider: false,
      structuredMessagesFile: true,
      fullContextMcp: true,
      markdownFallback: true,
      cliLaunch: false,
      maxCrossProviderStrategy: "C",
      uiVisibleHistoryCrossProvider: false,
      modelContextCrossProvider: true,
      notes:
        "Open checkout in Antigravity IDE/Desktop with CONTEXT.md, HANDOFF.md, and MCP server configured.",
    },
    limitations: [
      "Standalone agy CLI may be absent on IDE-only installs.",
      "Stop hooks report termination status only, not full conversation history.",
      "No documented cross-provider native import contract.",
    ],
    officialDocs: ["https://antigravity.google/docs/hooks/"],
  },
  copilot: {
    id: "copilot",
    name: "GitHub Copilot in VS Code",
    status: "supported",
    surfaces: ["VS Code Extension"],
    discovery: {
      supported: true,
      mode: "workspace-storage",
      notes:
        "Read-only scan of VS Code workspaceStorage/<hash>/chatSessions/*.json matched by workspace.json.",
    },
    capture: {
      hooks: true,
      streamJson: false,
      sessionExport: true,
      notes:
        ".github/hooks/harnessbaton.json plus Chat: Export Chat... JSON and workspaceStorage discovery.",
    },
    restoration: {
      nativeSameHarness: false,
      nativeCrossProvider: false,
      structuredMessagesFile: true,
      fullContextMcp: true,
      markdownFallback: true,
      cliLaunch: false,
      maxCrossProviderStrategy: "C",
      uiVisibleHistoryCrossProvider: false,
      modelContextCrossProvider: true,
      notes:
        "Open folder in VS Code, start a new Copilot Chat, and attach CONTEXT.md/HANDOFF.md or connect MCP.",
    },
    limitations: [
      "No official programmatic API to inject cross-provider history into Copilot Chat UI.",
      "Raw tool inputs/outputs and diffs in VS Code exports are omitted to prevent leaking file contents or secrets.",
    ],
    officialDocs: [
      "https://code.visualstudio.com/docs/copilot/customization/hooks",
      "https://code.visualstudio.com/docs/agents/run/sessions/session-history",
    ],
  },
  opencode: {
    id: "opencode",
    name: "OpenCode",
    status: "supported",
    surfaces: ["CLI", "Desktop"],
    discovery: {
      supported: true,
      mode: "official-cli",
      notes:
        "Uses documented `opencode session list --format json` and `opencode session export <id>` read-only.",
    },
    capture: {
      hooks: false,
      streamJson: true,
      sessionExport: true,
      notes:
        "CLI JSON stream, session export (v2.6 and legacy), and desktop bundled CLI support.",
    },
    restoration: {
      nativeSameHarness: true,
      nativeCrossProvider: false,
      structuredMessagesFile: true,
      fullContextMcp: true,
      markdownFallback: true,
      cliLaunch: true,
      maxCrossProviderStrategy: "C",
      uiVisibleHistoryCrossProvider: false,
      modelContextCrossProvider: true,
      notes:
        "OpenCode provides `opencode session import <file> --directory <dir>` for OpenCode JSON (same-harness Strategy A). Cross-provider uses Strategy C (`opencode run --file HANDOFF.md`) + MCP.",
    },
    limitations: [
      "No native hook configuration file.",
      "Cross-provider native import is only allowed when the payload conforms to OpenCode's documented JSON schema without fabricating native tool history.",
    ],
    officialDocs: ["https://opencode.ai/docs/cli/commands"],
  },
  cursor: {
    id: "cursor",
    name: "Cursor IDE & CLI",
    status: "supported",
    surfaces: ["IDE", "CLI (cursor-agent / agent)"],
    discovery: {
      supported: true,
      mode: "local-jsonl",
      notes:
        "Read-only scan of ~/.cursor/chats/ ($CURSOR_HOME/chats) JSON/JSONL records with strict allowlist.",
    },
    capture: {
      hooks: true,
      streamJson: true,
      sessionExport: true,
      notes:
        ".cursor/hooks.json (version 1: beforeSubmitPrompt, afterShellExecution, stop) plus allowlisted JSON/JSONL capture.",
    },
    restoration: {
      nativeSameHarness: true,
      nativeCrossProvider: false,
      structuredMessagesFile: true,
      fullContextMcp: true,
      markdownFallback: true,
      cliLaunch: false,
      maxCrossProviderStrategy: "C",
      uiVisibleHistoryCrossProvider: false,
      modelContextCrossProvider: true,
      notes:
        "cursor-agent resume handles Cursor's own sessions; cross-provider uses Full context + MCP (open folder in Cursor with CONTEXT.md / HANDOFF.md).",
    },
    limitations: [
      "No documented cross-provider native UI import API.",
      "Reasoning blocks, system/developer prompts, and credentials are strictly excluded.",
      "Automatic CLI launch is disabled until cursor-agent interactive launch flags are verified live.",
    ],
    officialDocs: ["https://cursor.com/docs/hooks"],
  },
  gemini: {
    id: "gemini",
    name: "Gemini CLI",
    status: "supported",
    surfaces: ["CLI"],
    discovery: {
      supported: true,
      mode: "local-jsonl",
      notes:
        "Read-only scan of ~/.gemini/tmp/**/chats/session-*.jsonl ($GEMINI_HOME/tmp) with strict allowlist.",
    },
    capture: {
      hooks: true,
      streamJson: true,
      sessionExport: true,
      notes:
        ".gemini/settings.json hooks (BeforeAgent, AfterTool, AfterAgent) plus JSONL session log capture.",
    },
    restoration: {
      nativeSameHarness: true,
      nativeCrossProvider: false,
      structuredMessagesFile: true,
      fullContextMcp: true,
      markdownFallback: true,
      cliLaunch: false,
      maxCrossProviderStrategy: "C",
      uiVisibleHistoryCrossProvider: false,
      modelContextCrossProvider: true,
      notes:
        "gemini /resume restores Gemini CLI's own sessions; cross-provider uses Full context + MCP (start gemini in the folder referencing CONTEXT.md / HANDOFF.md).",
    },
    limitations: [
      "No documented cross-provider native UI import API.",
      "Thought blocks, system instructions, and secret fields are strictly excluded.",
      "Automatic CLI launch is disabled until gemini interactive launch flags are verified live.",
    ],
    officialDocs: [
      "https://geminicli.com/docs/hooks/",
      "https://geminicli.com/docs/cli/settings/",
    ],
  },
  "copilot-cli": {
    id: "copilot-cli",
    name: "GitHub Copilot CLI",
    status: "supported",
    surfaces: ["CLI"],
    discovery: {
      supported: true,
      mode: "local-jsonl",
      notes:
        "Read-only scan of ~/.copilot/session-state/**/events.jsonl ($COPILOT_HOME/session-state) matched via session.start context gitRoot/cwd.",
    },
    capture: {
      hooks: true,
      streamJson: true,
      sessionExport: true,
      notes:
        ".github/hooks/harnessbaton-cli.json hooks plus events.jsonl stream capture and allowlisted session discovery.",
    },
    restoration: {
      nativeSameHarness: true,
      nativeCrossProvider: false,
      structuredMessagesFile: true,
      fullContextMcp: true,
      markdownFallback: true,
      cliLaunch: false,
      maxCrossProviderStrategy: "C",
      uiVisibleHistoryCrossProvider: false,
      modelContextCrossProvider: true,
      notes:
        "copilot --resume restores Copilot CLI's own sessions; cross-provider uses Full context + MCP (run copilot in the folder referencing CONTEXT.md / HANDOFF.md).",
    },
    limitations: [
      "No documented cross-provider native UI import API.",
      "system.message, instruction.update, reasoningOpaque/reasoningText/encryptedContent/reasoningBlocks, permission/hook/telemetry events are strictly excluded.",
      "VS Code's copilot-shim stub may report installed even if standalone Copilot CLI is not yet installed.",
    ],
    officialDocs: ["https://docs.github.com/en/copilot/how-tos/copilot-cli"],
  },
};

export function selectStrategy(
  from: ExtendedHarness,
  to: ExtendedHarness,
  options: { hasOpenCodeNativeExport?: boolean; hasMcp?: boolean } = {},
): {
  strategy: MigrationStrategy;
  label: string;
  uiVisibleHistory: boolean;
  modelContextAvailable: boolean;
  notes: string[];
} {
  if (to === "manual") {
    return {
      strategy: "D",
      label: STRATEGY_LABELS.D,
      uiVisibleHistory: false,
      modelContextAvailable: false,
      notes: ["Manual portable Markdown handoff selected."],
    };
  }
  const cap = harnessRegistry[to];
  if (
    from === to &&
    to === "opencode" &&
    options.hasOpenCodeNativeExport &&
    cap.restoration.nativeSameHarness
  ) {
    return {
      strategy: "A",
      label: STRATEGY_LABELS.A,
      uiVisibleHistory: true,
      modelContextAvailable: true,
      notes: [
        "Same-harness OpenCode export can be restored via `opencode session import` into a new isolated session.",
      ],
    };
  }
  if (cap.restoration.fullContextMcp && options.hasMcp !== false) {
    return {
      strategy: "C",
      label: STRATEGY_LABELS.C,
      uiVisibleHistory: false,
      modelContextAvailable: cap.restoration.modelContextCrossProvider,
      notes: [
        `${cap.name} does not expose a documented cross-provider native UI import API.`,
        "Full redacted transcript is searchable via local SQLite FTS5 + MCP and anchored by CONTEXT.md / HANDOFF.md.",
      ],
    };
  }
  return {
    strategy: "D",
    label: STRATEGY_LABELS.D,
    uiVisibleHistory: false,
    modelContextAvailable: false,
    notes: [`Using portable Markdown fallback for ${cap.name}.`],
  };
}

export function compatibilityMatrix(
  fromFilter?: ExtendedHarness,
  toFilter?: ExtendedHarness,
) {
  const rows = [];
  for (const from of PRIMARY_HARNESSES) {
    if (fromFilter && from !== fromFilter) continue;
    for (const to of PRIMARY_HARNESSES) {
      if (toFilter && to !== toFilter) continue;
      if (from === to) continue;
      const sel = selectStrategy(from, to);
      const srcCap =
        harnessRegistry[from as Exclude<ExtendedHarness, "manual">];
      const dstCap = harnessRegistry[to as Exclude<ExtendedHarness, "manual">];
      rows.push({
        from,
        to,
        strategy: sel.strategy,
        strategyLabel: sel.label,
        sourceDiscovery: srcCap.discovery.mode,
        destinationNativeImport: dstCap.restoration.nativeCrossProvider,
        destinationLaunch: dstCap.restoration.cliLaunch,
        uiVisibleHistory: sel.uiVisibleHistory,
        modelContextAvailable: sel.modelContextAvailable,
      });
    }
  }
  return rows;
}
