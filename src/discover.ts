import { spawnSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findBinary } from "./adapters.js";
import {
  ensure,
  hash,
  messageHash,
  now,
  redactWithStats,
  type ExtendedHarness,
  type MessageV2,
  type ToolCallRecordV2,
  type ToolResultRecordV2,
  type TerminalRecordV2,
  type RoleV2,
} from "./model.js";
import { harnessRegistry } from "./registry.js";

export type DiscoveredSession = {
  sessionId: string;
  harness: ExtendedHarness;
  title: string;
  project: string;
  messageCount: number;
  lastActivity: string;
  status: "active" | "interrupted" | "completed";
  compatibility: string;
  sourceRef: string;
};

export type LoadedSession = {
  sessionId: string;
  harness: ExtendedHarness;
  title: string;
  project: string;
  status: "active" | "interrupted" | "completed";
  messages: MessageV2[];
  toolCalls: ToolCallRecordV2[];
  toolResults: ToolResultRecordV2[];
  terminalHistory: TerminalRecordV2[];
  redactedCount: number;
  omittedCount: number;
  discoveredCount: number;
};

export interface DiscoveryAdapter {
  harness: ExtendedHarness;
  list(projectFilter?: string): DiscoveredSession[];
  load(sessionId: string, projectFilter?: string): LoadedSession;
}

function maskHome(s: string) {
  return s.replace(
    /(?:[A-Za-z]:[\\/]+Users[\\/]+|\/(?:home|Users)\/)[^\\/\r\n]+(?=[\\/])/gi,
    "~",
  );
}

function cleanText(raw: string): { text: string; redacted: number } {
  const { text, count } = redactWithStats(raw);
  return { text: maskHome(text).slice(0, 32768), redacted: count };
}

function normPath(p: string | undefined): string {
  if (!p || typeof p !== "string") return "";
  try {
    return realpathSync.native(p).toLowerCase();
  } catch {
    return resolve(p).toLowerCase();
  }
}

function matchesProject(candidate: string, filter?: string): boolean {
  if (!filter) return true;
  if (!candidate) return false;
  return normPath(candidate) === normPath(filter);
}

function safeIso(v: unknown, fallback: string): string {
  if (typeof v === "string" && !Number.isNaN(Date.parse(v)))
    return new Date(v).toISOString();
  if (typeof v === "number" && Number.isFinite(v)) {
    const ms = v < 1e12 ? v * 1000 : v;
    if (!Number.isNaN(new Date(ms).getTime()))
      return new Date(ms).toISOString();
  }
  return fallback;
}

function walkFiles(dir: string, ext: string, maxDepth = 5): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  const walk = (cur: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(cur, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile() && e.name.endsWith(ext)) out.push(full);
    }
  };
  walk(dir, 0);
  return out;
}

function makeMessage(params: {
  sid: string;
  seq: number;
  id?: string;
  parentId: string | null;
  timestamp: string;
  role: RoleV2;
  kind: MessageV2["kind"];
  harness: ExtendedHarness;
  text: string;
  model?: string;
  sourceSessionId?: string;
  toolCalls?: MessageV2["toolCalls"];
  redacted?: number;
}): MessageV2 {
  const content = [{ type: "text" as const, text: params.text }];
  const messageId =
    params.id?.slice(0, 160) ||
    `msg_${String(params.seq).padStart(4, "0")}_${hash(params.sid + ":" + params.seq + ":" + params.text).slice(0, 8)}`;
  return {
    schemaVersion: "2.0",
    messageId,
    sessionId: params.sid,
    parentMessageId: params.parentId,
    sequence: params.seq,
    timestamp: params.timestamp,
    role: params.role,
    kind: params.kind,
    sourceHarness: params.harness,
    content,
    attachments: [],
    toolCalls: params.toolCalls ?? [],
    metadata: {},
    ...(params.model ? { model: params.model.slice(0, 160) } : {}),
    ...(params.sourceSessionId
      ? { sourceSessionId: params.sourceSessionId.slice(0, 160) }
      : {}),
    ...(params.redacted ? { redactionCount: params.redacted } : {}),
    contentHash: messageHash({
      role: params.role,
      kind: params.kind,
      sourceHarness: params.harness,
      content,
    }),
  };
}

function readJsonLines(file: string, maxBytes = 32 * 1024 * 1024): any[] {
  const st = statSync(file);
  if (!st.isFile() || st.size > maxBytes) return [];
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const out: any[] = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {}
  }
  return out;
}

// --- OpenAI Codex rollout adapter (strictly allowlisted, read-only) ---
function parseCodexRollout(file: string): LoadedSession | undefined {
  const records = readJsonLines(file);
  if (!records.length) return undefined;
  const fallbackTs = statSync(file).mtime.toISOString();
  let sid = hash(file).slice(0, 16);
  let project = "";
  let model: string | undefined;
  let lastTs = fallbackTs;
  let completed = false;
  let redactedCount = 0;
  let omittedCount = 0;
  let discoveredCount = 0;
  const messages: MessageV2[] = [];
  const toolCalls: ToolCallRecordV2[] = [];
  const toolResults: ToolResultRecordV2[] = [];
  const terminalHistory: TerminalRecordV2[] = [];
  const seenTextKey = new Set<string>();
  let prevId: string | null = null;
  let seq = 0;

  const pushMsg = (
    role: RoleV2,
    kind: MessageV2["kind"],
    raw: string,
    ts: string,
    tcList: MessageV2["toolCalls"] = [],
    dedupeKey?: string,
  ) => {
    if (!raw || !raw.trim()) return;
    if (dedupeKey && seenTextKey.has(dedupeKey)) return;
    if (dedupeKey) seenTextKey.add(dedupeKey);
    const cleaned = cleanText(raw);
    redactedCount += cleaned.redacted;
    const m = makeMessage({
      sid,
      seq: ++seq,
      parentId: prevId,
      timestamp: ts,
      role,
      kind,
      harness: "codex",
      text: cleaned.text,
      model,
      sourceSessionId: sid,
      toolCalls: tcList,
      redacted: cleaned.redacted,
    });
    prevId = m.messageId;
    messages.push(m);
    return m;
  };

  for (const r of records) {
    if (!r || typeof r !== "object") continue;
    const ts = safeIso(r.timestamp, lastTs);
    lastTs = ts;
    const p = r.payload;
    if (r.type === "session_meta" && p && typeof p === "object") {
      if (typeof (p.id ?? p.session_id) === "string")
        sid = String(p.id ?? p.session_id);
      if (typeof p.cwd === "string") project = p.cwd;
      if (typeof p.model === "string") model = p.model;
      continue;
    }
    if (r.type === "event_msg" && p && typeof p === "object") {
      if (p.type === "task_complete") {
        completed = true;
        if (typeof p.last_agent_message === "string") {
          discoveredCount++;
          pushMsg(
            "assistant",
            "reply",
            p.last_agent_message,
            ts,
            [],
            "reply:" + hash(p.last_agent_message),
          );
        }
      } else if (p.type === "task_started") {
        completed = false;
      } else if (p.type === "token_count") {
        omittedCount++;
      } else if (p.type === "item_completed" && p.item) {
        const i = p.item;
        if (i.type === "agent_message" && typeof i.text === "string") {
          discoveredCount++;
          pushMsg(
            "assistant",
            "reply",
            i.text,
            ts,
            [],
            "reply:" + hash(i.text),
          );
        } else if (i.type === "command_execution") {
          discoveredCount++;
          const cmd = cleanText(String(i.command ?? ""));
          const out = cleanText(String(i.aggregated_output ?? ""));
          redactedCount += cmd.redacted + out.redacted;
          const exitCode = Number.isInteger(i.exit_code) ? i.exit_code : null;
          const tcId = "tc_" + (toolCalls.length + 1);
          const msg = pushMsg("tool", "tool", cmd.text, ts, [
            {
              toolCallId: tcId,
              name: "command_execution",
              summary: cmd.text.slice(0, 4096),
              status:
                exitCode === 0
                  ? "completed"
                  : exitCode !== null
                    ? "failed"
                    : "unknown",
            },
          ]);
          toolCalls.push({
            toolCallId: tcId,
            messageId: msg?.messageId,
            name: "command_execution",
            summary: cmd.text.slice(0, 4096),
            status:
              exitCode === 0
                ? "completed"
                : exitCode !== null
                  ? "failed"
                  : "unknown",
            exitCode,
            timestamp: ts,
          });
          if (out.text) {
            const resMsg = pushMsg(
              "tool",
              exitCode !== null && exitCode !== 0 ? "error" : "result",
              out.text,
              ts,
            );
            toolResults.push({
              toolCallId: tcId,
              messageId: resMsg?.messageId,
              name: "command_execution",
              output: out.text,
              isError: exitCode !== null && exitCode !== 0,
              exitCode,
              timestamp: ts,
            });
          }
          terminalHistory.push({
            id: "term_" + (terminalHistory.length + 1),
            messageId: msg?.messageId,
            command: cmd.text.slice(0, 4096),
            output: out.text,
            exitCode,
            timestamp: ts,
          });
        } else if (i.type === "reasoning") {
          omittedCount++;
        }
      }
      continue;
    }
    if (r.type === "response_item" && p && typeof p === "object") {
      if (p.type === "message") {
        // Strictly exclude developer/system instructions!
        if (p.role !== "user" && p.role !== "assistant") {
          omittedCount++;
          continue;
        }
        const parts = Array.isArray(p.content) ? p.content : [];
        const text = parts
          .filter(
            (part: any) =>
              part &&
              ["input_text", "output_text", "text"].includes(part.type) &&
              typeof part.text === "string",
          )
          .map((part: any) => part.text)
          .join("\n")
          .trim();
        if (!text) continue;
        // Skip Codex injected environment context blocks (<environment_context>, <permissions>, etc.)
        if (
          p.role === "user" &&
          /^<(?:environment_context|permissions instructions|user_instructions|collaboration_mode|AGENTS\.md)/i.test(
            text,
          )
        ) {
          omittedCount++;
          continue;
        }
        discoveredCount++;
        const kind = p.role === "user" ? "prompt" : "reply";
        pushMsg(p.role, kind, text, ts, [], kind + ":" + hash(text));
      } else if (p.type === "function_call" || p.type === "custom_tool_call") {
        discoveredCount++;
        const name = String(p.name ?? "tool").slice(0, 160);
        const argsRaw =
          typeof p.arguments === "string"
            ? p.arguments
            : typeof p.input === "string"
              ? p.input
              : "";
        const cleaned = cleanText(argsRaw);
        redactedCount += cleaned.redacted;
        const tcId = String(p.call_id ?? "tc_" + (toolCalls.length + 1)).slice(
          0,
          160,
        );
        const summary = (name + (cleaned.text ? " " + cleaned.text : "")).slice(
          0,
          4096,
        );
        const msg = pushMsg("tool", "tool", summary, ts, [
          { toolCallId: tcId, name, summary, status: "unknown" },
        ]);
        toolCalls.push({
          toolCallId: tcId,
          messageId: msg?.messageId,
          name,
          summary,
          status: "unknown",
          timestamp: ts,
        });
      } else if (
        p.type === "function_call_output" ||
        p.type === "custom_tool_call_output"
      ) {
        discoveredCount++;
        const out = cleanText(String(p.output ?? ""));
        redactedCount += out.redacted;
        const tcId = String(p.call_id ?? "").slice(0, 160);
        if (out.text) {
          const msg = pushMsg("tool", "result", out.text, ts);
          toolResults.push({
            toolCallId: tcId || "tc_unknown",
            messageId: msg?.messageId,
            output: out.text,
            isError: false,
            timestamp: ts,
          });
        }
      } else {
        omittedCount++;
      }
    }
  }
  if (!messages.length) return undefined;
  const title =
    messages.find((m) => m.kind === "prompt")?.content[0]?.type === "text"
      ? (
          messages.find((m) => m.kind === "prompt")!.content[0] as {
            type: "text";
            text: string;
          }
        ).text
          .split(/\r?\n/)[0]
          .slice(0, 100)
      : "Codex session " + sid.slice(0, 8);
  return {
    sessionId: sid,
    harness: "codex",
    title,
    project,
    status: completed ? "completed" : "interrupted",
    messages,
    toolCalls,
    toolResults,
    terminalHistory,
    redactedCount,
    omittedCount,
    discoveredCount,
  };
}

export const codexDiscoveryAdapter: DiscoveryAdapter = {
  harness: "codex",
  list(projectFilter) {
    const base = join(
      process.env.CODEX_HOME || join(homedir(), ".codex"),
      "sessions",
    );
    const files = walkFiles(base, ".jsonl", 4);
    const out: DiscoveredSession[] = [];
    for (const file of files) {
      const loaded = parseCodexRollout(file);
      if (!loaded) continue;
      if (!matchesProject(loaded.project, projectFilter)) continue;
      out.push({
        sessionId: loaded.sessionId,
        harness: "codex",
        title: loaded.title,
        project: maskHome(loaded.project),
        messageCount: loaded.messages.length,
        lastActivity: loaded.messages.at(-1)?.timestamp ?? now(),
        status: loaded.status,
        compatibility: "Strategy C (Full context + MCP + launch)",
        sourceRef: file,
      });
    }
    return out.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  },
  load(sessionId, projectFilter) {
    const base = join(
      process.env.CODEX_HOME || join(homedir(), ".codex"),
      "sessions",
    );
    for (const file of walkFiles(base, ".jsonl", 4)) {
      const loaded = parseCodexRollout(file);
      if (!loaded) continue;
      if (
        (loaded.sessionId === sessionId ||
          loaded.sessionId.startsWith(sessionId)) &&
        matchesProject(loaded.project, projectFilter)
      )
        return loaded;
    }
    throw Error("Codex session not found: " + sessionId);
  },
};

// --- Claude Code project JSONL adapter (strictly allowlisted, read-only) ---
function parseClaudeSession(file: string): LoadedSession | undefined {
  const records = readJsonLines(file);
  if (!records.length) return undefined;
  const fallbackTs = statSync(file).mtime.toISOString();
  let sid = hash(file).slice(0, 16);
  let project = "";
  let lastTs = fallbackTs;
  let completed = false;
  let redactedCount = 0;
  let omittedCount = 0;
  let discoveredCount = 0;
  const messages: MessageV2[] = [];
  const toolCalls: ToolCallRecordV2[] = [];
  const toolResults: ToolResultRecordV2[] = [];
  const terminalHistory: TerminalRecordV2[] = [];
  const bashCommands = new Map<
    string,
    { cmd: string; ts: string; msgId: string }
  >();
  const uuidToMsgId = new Map<string, string>();
  let prevId: string | null = null;
  let seq = 0;

  for (const r of records) {
    if (!r || typeof r !== "object") continue;
    if (typeof r.sessionId === "string") sid = r.sessionId;
    if (typeof r.cwd === "string" && !project) project = r.cwd;
    const ts = safeIso(r.timestamp, lastTs);
    lastTs = ts;
    // Strictly skip api-request-route (contains credential!), api-request, cost-state, thinking, etc.
    if (r.type !== "user" && r.type !== "assistant" && r.type !== "result") {
      omittedCount++;
      continue;
    }
    if (r.type === "result") {
      completed = r.is_error === false && r.subtype === "success";
      continue;
    }
    if (r.type === "user") completed = false;
    else if (r.type === "assistant")
      completed = r.message?.stop_reason === "end_turn";
    if (r.isSidechain === true) {
      omittedCount++;
      continue;
    }
    const parentId =
      (typeof r.parentUuid === "string" && uuidToMsgId.get(r.parentUuid)) ||
      prevId;
    const model =
      typeof r.message?.model === "string" ? r.message.model : undefined;
    const content = r.message?.content;
    const pushPart = (
      role: RoleV2,
      kind: MessageV2["kind"],
      raw: string,
      tcList: MessageV2["toolCalls"] = [],
      explicitUuid?: string,
    ) => {
      if (!raw || !raw.trim()) return;
      const cleaned = cleanText(raw);
      redactedCount += cleaned.redacted;
      const m = makeMessage({
        sid,
        seq: ++seq,
        id: explicitUuid,
        parentId,
        timestamp: ts,
        role,
        kind,
        harness: "claude",
        text: cleaned.text,
        model,
        sourceSessionId: sid,
        toolCalls: tcList,
        redacted: cleaned.redacted,
      });
      prevId = m.messageId;
      if (typeof r.uuid === "string" && !uuidToMsgId.has(r.uuid))
        uuidToMsgId.set(r.uuid, m.messageId);
      messages.push(m);
      return m;
    };

    if (typeof content === "string") {
      discoveredCount++;
      pushPart(
        r.type === "user" ? "user" : "assistant",
        r.type === "user" ? "prompt" : "reply",
        content,
      );
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        if (part.type === "thinking" || part.type === "redacted_thinking") {
          omittedCount++;
          continue;
        }
        if (part.type === "text" && typeof part.text === "string") {
          discoveredCount++;
          pushPart(
            r.type === "user" ? "user" : "assistant",
            r.type === "user" ? "prompt" : "reply",
            part.text,
          );
        } else if (part.type === "tool_use" && r.type === "assistant") {
          discoveredCount++;
          const name = String(part.name ?? "tool").slice(0, 160);
          const tcId = String(part.id ?? "tc_" + (toolCalls.length + 1)).slice(
            0,
            160,
          );
          const cmd =
            typeof part.input?.command === "string" ? part.input.command : "";
          const summaryRaw = cmd
            ? `${name}: ${cmd}`
            : `${name} ${JSON.stringify(part.input ?? {}).slice(0, 512)}`;
          const cleaned = cleanText(summaryRaw);
          redactedCount += cleaned.redacted;
          const m = pushPart("tool", "tool", cleaned.text, [
            {
              toolCallId: tcId,
              name,
              summary: cleaned.text.slice(0, 4096),
              status: "unknown",
            },
          ]);
          toolCalls.push({
            toolCallId: tcId,
            messageId: m?.messageId,
            name,
            summary: cleaned.text.slice(0, 4096),
            status: "unknown",
            timestamp: ts,
          });
          if (name === "Bash" && cmd && m)
            bashCommands.set(tcId, {
              cmd: cleanText(cmd).text,
              ts,
              msgId: m.messageId,
            });
        } else if (part.type === "tool_result" && r.type === "user") {
          discoveredCount++;
          const rawOut = Array.isArray(part.content)
            ? part.content
                .filter(
                  (x: any) => x?.type === "text" && typeof x.text === "string",
                )
                .map((x: any) => x.text)
                .join("\n")
            : String(part.content ?? "");
          const cleaned = cleanText(rawOut);
          redactedCount += cleaned.redacted;
          const tcId = String(part.tool_use_id ?? "").slice(0, 160);
          const exitMatch = cleaned.text.match(
            /^Exit code (\d{1,3})\r?(?:\n|$)/,
          );
          const exitCode = exitMatch ? Number(exitMatch[1]) : null;
          const isError =
            part.is_error === true || (exitCode !== null && exitCode > 0);
          const m = pushPart(
            "tool",
            isError ? "error" : "result",
            cleaned.text,
          );
          toolResults.push({
            toolCallId: tcId || "tc_unknown",
            messageId: m?.messageId,
            output: cleaned.text,
            isError,
            exitCode,
            timestamp: ts,
          });
          const cmdInfo = bashCommands.get(tcId);
          if (cmdInfo) {
            bashCommands.delete(tcId);
            terminalHistory.push({
              id: "term_" + (terminalHistory.length + 1),
              messageId: cmdInfo.msgId,
              command: cmdInfo.cmd.slice(0, 4096),
              output: cleaned.text,
              exitCode,
              timestamp: ts,
            });
          }
        }
      }
    }
  }
  if (!messages.length) return undefined;
  const firstPrompt = messages.find((m) => m.kind === "prompt");
  const title =
    firstPrompt?.content[0]?.type === "text"
      ? firstPrompt.content[0].text.split(/\r?\n/)[0].slice(0, 100)
      : "Claude session " + sid.slice(0, 8);
  return {
    sessionId: sid,
    harness: "claude",
    title,
    project,
    status: completed ? "completed" : "interrupted",
    messages,
    toolCalls,
    toolResults,
    terminalHistory,
    redactedCount,
    omittedCount,
    discoveredCount,
  };
}

export const claudeDiscoveryAdapter: DiscoveryAdapter = {
  harness: "claude",
  list(projectFilter) {
    const base = join(homedir(), ".claude", "projects");
    const out: DiscoveredSession[] = [];
    for (const file of walkFiles(base, ".jsonl", 2)) {
      const loaded = parseClaudeSession(file);
      if (!loaded) continue;
      if (!matchesProject(loaded.project, projectFilter)) continue;
      out.push({
        sessionId: loaded.sessionId,
        harness: "claude",
        title: loaded.title,
        project: maskHome(loaded.project),
        messageCount: loaded.messages.length,
        lastActivity: loaded.messages.at(-1)?.timestamp ?? now(),
        status: loaded.status,
        compatibility: "Strategy C (Full context + MCP + launch)",
        sourceRef: file,
      });
    }
    return out.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  },
  load(sessionId, projectFilter) {
    const base = join(homedir(), ".claude", "projects");
    for (const file of walkFiles(base, ".jsonl", 2)) {
      const loaded = parseClaudeSession(file);
      if (!loaded) continue;
      if (
        (loaded.sessionId === sessionId ||
          loaded.sessionId.startsWith(sessionId)) &&
        matchesProject(loaded.project, projectFilter)
      )
        return loaded;
    }
    throw Error("Claude session not found: " + sessionId);
  },
};

// --- OpenCode official CLI adapter (strictly read-only CLI invocation) ---
function runOpenCode(args: string[], cwd?: string) {
  const bin = findBinary("opencode");
  ensure(bin, "OpenCode CLI not installed");
  const r = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    timeout: 15000,
    maxBuffer: 24 * 1024 * 1024,
    shell: false,
  });
  ensure(r.status === 0, "OpenCode command failed");
  return r.stdout;
}

export function parseOpenCodeExport(
  data: any,
  fallbackProject = "",
): LoadedSession {
  const sid = String(
    data?.info?.id ??
      data?.id ??
      hash(JSON.stringify(data).slice(0, 512)).slice(0, 16),
  );
  const title = String(
    data?.info?.title ?? data?.title ?? "OpenCode session " + sid.slice(0, 8),
  ).slice(0, 120);
  const project = String(data?.info?.directory ?? fallbackProject);
  let redactedCount = 0;
  let omittedCount = 0;
  let discoveredCount = 0;
  let completed = false;
  const messages: MessageV2[] = [];
  const toolCalls: ToolCallRecordV2[] = [];
  const toolResults: ToolResultRecordV2[] = [];
  const terminalHistory: TerminalRecordV2[] = [];
  let prevId: string | null = null;
  let seq = 0;
  const list = Array.isArray(data?.messages) ? data.messages : [];
  const push = (
    role: RoleV2,
    kind: MessageV2["kind"],
    raw: string,
    ts: string,
    model?: string,
    tcList: MessageV2["toolCalls"] = [],
  ) => {
    if (!raw || !raw.trim()) return;
    const c = cleanText(raw);
    redactedCount += c.redacted;
    const m = makeMessage({
      sid,
      seq: ++seq,
      parentId: prevId,
      timestamp: ts,
      role,
      kind,
      harness: "opencode",
      text: c.text,
      model,
      sourceSessionId: sid,
      toolCalls: tcList,
      redacted: c.redacted,
    });
    prevId = m.messageId;
    messages.push(m);
    return m;
  };
  const handleTool = (p: any, ts: string, model?: string) => {
    const state = p.state ?? {};
    const name = String(p.tool ?? p.name ?? "tool").slice(0, 160);
    const shell = ["bash", "shell"].includes(name);
    const cmd =
      typeof state.input?.command === "string" ? state.input.command : "";
    const exit = state.metadata?.metadata?.exit ?? state.metadata?.exit;
    const exitCode = Number.isInteger(exit) ? Number(exit) : null;
    const tcId = String(
      p.callID ?? p.id ?? "tc_" + (toolCalls.length + 1),
    ).slice(0, 160);
    const summaryRaw = shell && cmd ? `${name}: ${cmd}` : name;
    const msg = push("tool", "tool", summaryRaw, ts, model, [
      {
        toolCallId: tcId,
        name,
        summary: summaryRaw.slice(0, 4096),
        status:
          state.status === "error" || state.status === "failed"
            ? "failed"
            : state.status === "completed"
              ? "completed"
              : "unknown",
      },
    ]);
    toolCalls.push({
      toolCallId: tcId,
      messageId: msg?.messageId,
      name,
      summary: summaryRaw.slice(0, 4096),
      status:
        state.status === "error" || state.status === "failed"
          ? "failed"
          : state.status === "completed"
            ? "completed"
            : "unknown",
      exitCode,
      timestamp: ts,
    });
    const outText =
      typeof state.output === "string"
        ? state.output
        : Array.isArray(state.content)
          ? state.content
              .filter(
                (x: any) => x?.type === "text" && typeof x.text === "string",
              )
              .map((x: any) => x.text)
              .join("\n")
          : typeof state.error === "string"
            ? state.error
            : "";
    if (outText) {
      const isErr =
        state.status === "error" ||
        state.status === "failed" ||
        (exitCode !== null && exitCode !== 0);
      const res = push("tool", isErr ? "error" : "result", outText, ts, model);
      toolResults.push({
        toolCallId: tcId,
        messageId: res?.messageId,
        name,
        output: cleanText(outText).text,
        isError: isErr,
        exitCode,
        timestamp: ts,
      });
    }
    if (shell && cmd) {
      terminalHistory.push({
        id: "term_" + (terminalHistory.length + 1),
        messageId: msg?.messageId,
        command: cleanText(cmd).text.slice(0, 4096),
        output: cleanText(outText).text,
        exitCode,
        timestamp: ts,
      });
    }
  };
  for (const msg of list) {
    const ts = safeIso(
      msg?.info?.time?.created ?? msg?.time ?? msg?.timestamp,
      now(),
    );
    if (msg?.info?.role && Array.isArray(msg.parts)) {
      const role = msg.info.role;
      const model =
        typeof msg.info.modelID === "string" ? msg.info.modelID : undefined;
      for (const p of msg.parts) {
        if (
          p?.type === "text" &&
          !p.synthetic &&
          !p.ignored &&
          typeof p.text === "string"
        ) {
          discoveredCount++;
          push(
            role === "user" ? "user" : "assistant",
            role === "user" ? "prompt" : "reply",
            p.text,
            ts,
            model,
          );
        } else if (p?.type === "tool") {
          discoveredCount++;
          handleTool(p, ts, model);
        } else omittedCount++;
      }
      continue;
    }
    if (msg?.type === "user" && typeof msg.text === "string") {
      discoveredCount++;
      push("user", "prompt", msg.text, ts);
    } else if (msg?.type === "assistant" && Array.isArray(msg.content)) {
      const model =
        typeof msg.model?.id === "string" ? msg.model.id : undefined;
      for (const p of msg.content) {
        if (
          p?.type === "text" &&
          !p.synthetic &&
          !p.ignored &&
          typeof p.text === "string"
        ) {
          discoveredCount++;
          push("assistant", "reply", p.text, ts, model);
        } else if (p?.type === "tool") {
          discoveredCount++;
          handleTool(p, ts, model);
        } else omittedCount++;
      }
    } else if (msg?.type === "idle") {
      completed = msg.outcome === "succeeded";
    }
  }
  return {
    sessionId: sid,
    harness: "opencode",
    title,
    project,
    status: completed ? "completed" : "interrupted",
    messages,
    toolCalls,
    toolResults,
    terminalHistory,
    redactedCount,
    omittedCount,
    discoveredCount,
  };
}

export const opencodeDiscoveryAdapter: DiscoveryAdapter = {
  harness: "opencode",
  list(projectFilter) {
    if (!findBinary("opencode")) return [];
    try {
      const raw = runOpenCode(
        ["session", "list", "--max-count", "50", "--format", "json"],
        projectFilter,
      );
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed?.sessions ?? []);
      return list.map((s: any) => ({
        sessionId: String(s.id ?? ""),
        harness: "opencode" as const,
        title: String(s.title ?? s.id ?? "OpenCode session").slice(0, 120),
        project: maskHome(String(s.directory ?? projectFilter ?? "")),
        messageCount: Number(s.messageCount ?? s.messages ?? 0),
        lastActivity: safeIso(s.updated ?? s.time?.updated ?? s.created, now()),
        status: "interrupted" as const,
        compatibility:
          "Strategy A (same-harness) / Strategy C (cross-provider)",
        sourceRef: "opencode session export " + String(s.id ?? ""),
      }));
    } catch {
      return [];
    }
  },
  load(sessionId, projectFilter) {
    const raw = runOpenCode(["session", "export", sessionId], projectFilter);
    return parseOpenCodeExport(JSON.parse(raw), projectFilter ?? "");
  },
};

// --- GitHub Copilot in VS Code workspaceStorage adapter (read-only) ---
function vscodeStorageRoots(): string[] {
  const h = homedir();
  if (process.platform === "win32" && process.env.APPDATA)
    return [join(process.env.APPDATA, "Code", "User", "workspaceStorage")];
  if (process.platform === "darwin")
    return [
      join(
        h,
        "Library",
        "Application Support",
        "Code",
        "User",
        "workspaceStorage",
      ),
    ];
  return [join(h, ".config", "Code", "User", "workspaceStorage")];
}

function parseCopilotChat(
  file: string,
  project: string,
): LoadedSession | undefined {
  let r: any;
  try {
    r = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
  if (!r || !Array.isArray(r.requests)) return undefined;
  const sid = String(r.sessionId ?? hash(file).slice(0, 16));
  const fallbackTs = statSync(file).mtime.toISOString();
  let redactedCount = 0;
  let omittedCount = 0;
  let discoveredCount = 0;
  let completed = false;
  const messages: MessageV2[] = [];
  const toolCalls: ToolCallRecordV2[] = [];
  const toolResults: ToolResultRecordV2[] = [];
  let prevId: string | null = null;
  let seq = 0;

  for (const q of r.requests) {
    if (!q || typeof q !== "object") continue;
    const ts = safeIso(q.timestamp ?? q.modelState?.completedAt, fallbackTs);
    const parts: any[] = Array.isArray(q.response) ? q.response : [];
    const model =
      parts.find((p) => p?.kind === "autoModeResolution")?.resolved?.id ??
      q.modelId;
    if (typeof q.message?.text === "string" && q.message.text.trim()) {
      discoveredCount++;
      const c = cleanText(q.message.text);
      redactedCount += c.redacted;
      const m = makeMessage({
        sid,
        seq: ++seq,
        parentId: prevId,
        timestamp: ts,
        role: "user",
        kind: "prompt",
        harness: "copilot",
        text: c.text,
        model,
        sourceSessionId: sid,
        redacted: c.redacted,
      });
      prevId = m.messageId;
      messages.push(m);
    }
    let visible = false;
    for (const p of parts) {
      if (!p || typeof p !== "object") continue;
      if (p.kind === undefined || p.kind === "markdownContent") {
        const val = p.value?.value ?? p.value;
        if (typeof val === "string" && val.trim()) {
          visible = true;
          discoveredCount++;
          const c = cleanText(val);
          redactedCount += c.redacted;
          const m = makeMessage({
            sid,
            seq: ++seq,
            parentId: prevId,
            timestamp: ts,
            role: "assistant",
            kind: "reply",
            harness: "copilot",
            text: c.text,
            model,
            sourceSessionId: sid,
            redacted: c.redacted,
          });
          prevId = m.messageId;
          messages.push(m);
        }
      } else if (
        p.kind === "toolInvocationSerialized" &&
        typeof p.toolId === "string"
      ) {
        // Strictly omit raw tool inputs/outputs/diffs!
        discoveredCount++;
        const status =
          p.resultDetails?.isError === true
            ? "failed"
            : p.isComplete === true
              ? "completed"
              : "unknown";
        const tcId = "tc_" + (toolCalls.length + 1);
        const m = makeMessage({
          sid,
          seq: ++seq,
          parentId: prevId,
          timestamp: ts,
          role: "tool",
          kind: "tool",
          harness: "copilot",
          text: p.toolId,
          model,
          sourceSessionId: sid,
          toolCalls: [
            { toolCallId: tcId, name: p.toolId, summary: p.toolId, status },
          ],
        });
        prevId = m.messageId;
        messages.push(m);
        toolCalls.push({
          toolCallId: tcId,
          messageId: m.messageId,
          name: p.toolId,
          summary: p.toolId,
          status,
          timestamp: ts,
        });
      } else if (
        p.kind === "externalEdit" &&
        p.uri?.scheme === "file" &&
        typeof p.uri.path === "string"
      ) {
        discoveredCount++;
        const name = p.uri.path.split(/[\\/]/).pop() ?? "";
        const m = makeMessage({
          sid,
          seq: ++seq,
          parentId: prevId,
          timestamp: ts,
          role: "tool",
          kind: "result",
          harness: "copilot",
          text: `Reported ${String(p.editKind ?? "edit")}: ${name}`,
          model,
          sourceSessionId: sid,
        });
        prevId = m.messageId;
        messages.push(m);
      } else {
        omittedCount++;
      }
    }
    completed =
      !q.result?.errorDetails &&
      !q.isCanceled &&
      visible &&
      q.modelState?.value === 1 &&
      Number.isFinite(q.modelState.completedAt);
  }
  if (!messages.length) return undefined;
  const firstPrompt = messages.find((m) => m.kind === "prompt");
  const title =
    typeof r.customTitle === "string" && r.customTitle.trim()
      ? r.customTitle.slice(0, 120)
      : firstPrompt?.content[0]?.type === "text"
        ? firstPrompt.content[0].text.split(/\r?\n/)[0].slice(0, 100)
        : "Copilot chat " + sid.slice(0, 8);
  return {
    sessionId: sid,
    harness: "copilot",
    title,
    project,
    status: completed ? "completed" : "interrupted",
    messages,
    toolCalls,
    toolResults,
    terminalHistory: [],
    redactedCount,
    omittedCount,
    discoveredCount,
  };
}

function resolveVscodeFolder(workspaceJsonPath: string): string {
  try {
    const ws = JSON.parse(readFileSync(workspaceJsonPath, "utf8"));
    if (typeof ws.folder === "string" && ws.folder.startsWith("file://"))
      return fileURLToPath(ws.folder);
  } catch {}
  return "";
}

export const copilotDiscoveryAdapter: DiscoveryAdapter = {
  harness: "copilot",
  list(projectFilter) {
    const out: DiscoveredSession[] = [];
    for (const root of vscodeStorageRoots()) {
      if (!existsSync(root)) continue;
      let dirs;
      try {
        dirs = readdirSync(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const proj = resolveVscodeFolder(join(root, d.name, "workspace.json"));
        if (projectFilter && !matchesProject(proj, projectFilter)) continue;
        const chatDir = join(root, d.name, "chatSessions");
        for (const f of walkFiles(chatDir, ".json", 1)) {
          const loaded = parseCopilotChat(f, proj);
          if (!loaded) continue;
          out.push({
            sessionId: loaded.sessionId,
            harness: "copilot",
            title: loaded.title,
            project: maskHome(proj),
            messageCount: loaded.messages.length,
            lastActivity: loaded.messages.at(-1)?.timestamp ?? now(),
            status: loaded.status,
            compatibility: "Strategy C (Full context + MCP)",
            sourceRef: f,
          });
        }
      }
    }
    return out.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  },
  load(sessionId, projectFilter) {
    for (const root of vscodeStorageRoots()) {
      if (!existsSync(root)) continue;
      let dirs;
      try {
        dirs = readdirSync(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const proj = resolveVscodeFolder(join(root, d.name, "workspace.json"));
        if (projectFilter && !matchesProject(proj, projectFilter)) continue;
        for (const f of walkFiles(
          join(root, d.name, "chatSessions"),
          ".json",
          1,
        )) {
          const loaded = parseCopilotChat(f, proj);
          if (
            loaded &&
            (loaded.sessionId === sessionId ||
              loaded.sessionId.startsWith(sessionId))
          )
            return loaded;
        }
      }
    }
    throw Error("Copilot session not found: " + sessionId);
  },
};

export const antigravityDiscoveryAdapter: DiscoveryAdapter = {
  harness: "antigravity",
  list() {
    return [];
  },
  load() {
    throw Error(
      harnessRegistry.antigravity.discovery.notes +
        " Use `agent-session checkpoint` or hooks to record Antigravity sessions.",
    );
  },
};

// --- Cursor IDE & CLI adapter (strictly allowlisted, read-only) ---
export function parseCursorSession(
  file: string,
  fallbackProject = "",
): LoadedSession | undefined {
  let records: any[] = [];
  if (file.endsWith(".jsonl")) {
    records = readJsonLines(file);
  } else {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      records = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.messages)
          ? parsed.messages
          : [parsed];
    } catch {
      return undefined;
    }
  }
  if (!records.length) return undefined;
  const fallbackTs = statSync(file).mtime.toISOString();
  let sid = hash(file).slice(0, 16);
  let project = fallbackProject;
  let lastTs = fallbackTs;
  let completed = false;
  let redactedCount = 0;
  let omittedCount = 0;
  let discoveredCount = 0;
  const messages: MessageV2[] = [];
  const toolCalls: ToolCallRecordV2[] = [];
  const toolResults: ToolResultRecordV2[] = [];
  const terminalHistory: TerminalRecordV2[] = [];
  let prevId: string | null = null;
  let seq = 0;

  const push = (
    role: RoleV2,
    kind: MessageV2["kind"],
    raw: string,
    ts: string,
    model?: string,
    tcList: MessageV2["toolCalls"] = [],
  ) => {
    if (!raw || !raw.trim()) return;
    const c = cleanText(raw);
    redactedCount += c.redacted;
    const m = makeMessage({
      sid,
      seq: ++seq,
      parentId: prevId,
      timestamp: ts,
      role,
      kind,
      harness: "cursor",
      text: c.text,
      model,
      sourceSessionId: sid,
      toolCalls: tcList,
      redacted: c.redacted,
    });
    prevId = m.messageId;
    messages.push(m);
    return m;
  };

  for (const r of records) {
    if (!r || typeof r !== "object") continue;
    if (typeof (r.session_id ?? r.sessionId ?? r.conversation_id) === "string")
      sid = String(r.session_id ?? r.sessionId ?? r.conversation_id);
    if (typeof (r.cwd ?? r.workspace) === "string" && !project)
      project = String(r.cwd ?? r.workspace);
    const ts = safeIso(r.timestamp ?? r.createdAt, lastTs);
    lastTs = ts;
    const hookName = r.hook_event_name ?? r.hookEventName ?? r.event;
    if (hookName === "beforeSubmitPrompt" && typeof r.prompt === "string") {
      discoveredCount++;
      completed = false;
      push("user", "prompt", r.prompt, ts, r.model);
      continue;
    }
    if (hookName === "afterShellExecution") {
      discoveredCount++;
      const cmd = String(r.command ?? "");
      const out = String(r.output ?? "");
      const exitCode = Number.isInteger(r.exit_code ?? r.exitCode)
        ? Number(r.exit_code ?? r.exitCode)
        : null;
      const tcId = "tc_" + (toolCalls.length + 1);
      const msg = push("tool", "tool", cmd || "shell", ts, r.model, [
        {
          toolCallId: tcId,
          name: "shell",
          summary: cleanText(cmd).text.slice(0, 4096),
          status:
            exitCode === 0
              ? "completed"
              : exitCode !== null
                ? "failed"
                : "unknown",
        },
      ]);
      toolCalls.push({
        toolCallId: tcId,
        messageId: msg?.messageId,
        name: "shell",
        summary: cleanText(cmd).text.slice(0, 4096),
        status:
          exitCode === 0
            ? "completed"
            : exitCode !== null
              ? "failed"
              : "unknown",
        exitCode,
        timestamp: ts,
      });
      if (out) {
        const resMsg = push(
          "tool",
          exitCode !== null && exitCode !== 0 ? "error" : "result",
          out,
          ts,
          r.model,
        );
        toolResults.push({
          toolCallId: tcId,
          messageId: resMsg?.messageId,
          name: "shell",
          output: cleanText(out).text,
          isError: exitCode !== null && exitCode !== 0,
          exitCode,
          timestamp: ts,
        });
      }
      if (cmd)
        terminalHistory.push({
          id: "term_" + (terminalHistory.length + 1),
          messageId: msg?.messageId,
          command: cleanText(cmd).text.slice(0, 4096),
          output: cleanText(out).text,
          exitCode,
          timestamp: ts,
        });
      continue;
    }
    if (hookName === "stop") {
      completed = r.status !== "aborted" && r.status !== "error";
      if (typeof r.last_assistant_message === "string")
        push("assistant", "reply", r.last_assistant_message, ts, r.model);
      continue;
    }
    // Generic allowlisted user/assistant records (strictly skip system/developer/reasoning).
    const role = r.role ?? r.type;
    if (role === "user" || role === "assistant") {
      const text =
        typeof r.text === "string"
          ? r.text
          : typeof r.content === "string"
            ? r.content
            : Array.isArray(r.content)
              ? r.content
                  .filter(
                    (p: any) =>
                      p && p.type === "text" && typeof p.text === "string",
                  )
                  .map((p: any) => p.text)
                  .join("\n")
              : "";
      if (text.trim()) {
        discoveredCount++;
        completed = role === "assistant";
        push(
          role,
          role === "user" ? "prompt" : "reply",
          text,
          ts,
          typeof r.model === "string" ? r.model : undefined,
        );
      }
    } else {
      omittedCount++;
    }
  }
  if (!messages.length) return undefined;
  const firstPrompt = messages.find((m) => m.kind === "prompt");
  const title =
    firstPrompt?.content[0]?.type === "text"
      ? firstPrompt.content[0].text.split(/\r?\n/)[0].slice(0, 100)
      : "Cursor session " + sid.slice(0, 8);
  return {
    sessionId: sid,
    harness: "cursor",
    title,
    project,
    status: completed ? "completed" : "interrupted",
    messages,
    toolCalls,
    toolResults,
    terminalHistory,
    redactedCount,
    omittedCount,
    discoveredCount,
  };
}

export const cursorDiscoveryAdapter: DiscoveryAdapter = {
  harness: "cursor",
  list(projectFilter) {
    const base = join(
      process.env.CURSOR_HOME || join(homedir(), ".cursor"),
      "chats",
    );
    const out: DiscoveredSession[] = [];
    for (const file of [
      ...walkFiles(base, ".jsonl", 4),
      ...walkFiles(base, ".json", 4),
    ]) {
      const loaded = parseCursorSession(file);
      if (!loaded) continue;
      if (!matchesProject(loaded.project, projectFilter)) continue;
      out.push({
        sessionId: loaded.sessionId,
        harness: "cursor",
        title: loaded.title,
        project: maskHome(loaded.project),
        messageCount: loaded.messages.length,
        lastActivity: loaded.messages.at(-1)?.timestamp ?? now(),
        status: loaded.status,
        compatibility: "Strategy C (Full context + MCP)",
        sourceRef: file,
      });
    }
    return out.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  },
  load(sessionId, projectFilter) {
    const base = join(
      process.env.CURSOR_HOME || join(homedir(), ".cursor"),
      "chats",
    );
    for (const file of [
      ...walkFiles(base, ".jsonl", 4),
      ...walkFiles(base, ".json", 4),
    ]) {
      const loaded = parseCursorSession(file);
      if (
        loaded &&
        (loaded.sessionId === sessionId ||
          loaded.sessionId.startsWith(sessionId)) &&
        matchesProject(loaded.project, projectFilter)
      )
        return loaded;
    }
    throw Error("Cursor session not found: " + sessionId);
  },
};

// --- Gemini CLI session adapter (strictly allowlisted, read-only) ---
export function parseGeminiSession(file: string): LoadedSession | undefined {
  let records: any[] = [];
  if (file.endsWith(".jsonl")) {
    records = readJsonLines(file);
  } else {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(parsed?.messages))
        records = [
          {
            type: "session_metadata",
            sessionId: parsed.sessionId,
            cwd: parsed.cwd ?? parsed.projectDir,
            startTime: parsed.startTime,
          },
          ...parsed.messages,
        ];
      else records = Array.isArray(parsed) ? parsed : [];
    } catch {
      return undefined;
    }
  }
  if (!records.length) return undefined;
  const fallbackTs = statSync(file).mtime.toISOString();
  let sid = hash(file).slice(0, 16);
  let project = "";
  let lastTs = fallbackTs;
  let completed = false;
  let redactedCount = 0;
  let omittedCount = 0;
  let discoveredCount = 0;
  const messages: MessageV2[] = [];
  const toolCalls: ToolCallRecordV2[] = [];
  const toolResults: ToolResultRecordV2[] = [];
  let prevId: string | null = null;
  let seq = 0;

  const push = (
    role: RoleV2,
    kind: MessageV2["kind"],
    raw: string,
    ts: string,
    model?: string,
    tcList: MessageV2["toolCalls"] = [],
  ) => {
    if (!raw || !raw.trim()) return;
    const c = cleanText(raw);
    redactedCount += c.redacted;
    const m = makeMessage({
      sid,
      seq: ++seq,
      parentId: prevId,
      timestamp: ts,
      role,
      kind,
      harness: "gemini",
      text: c.text,
      model,
      sourceSessionId: sid,
      toolCalls: tcList,
      redacted: c.redacted,
    });
    prevId = m.messageId;
    messages.push(m);
    return m;
  };

  for (const r of records) {
    if (!r || typeof r !== "object") continue;
    const ts = safeIso(r.timestamp ?? r.startTime, lastTs);
    lastTs = ts;
    if (r.type === "session_metadata") {
      if (typeof (r.sessionId ?? r.id) === "string")
        sid = String(r.sessionId ?? r.id);
      if (typeof (r.cwd ?? r.projectDir ?? r.projectRoot) === "string")
        project = String(r.cwd ?? r.projectDir ?? r.projectRoot);
      continue;
    }
    if (r.type === "user" || r.role === "user") {
      const text =
        typeof r.content === "string"
          ? r.content
          : Array.isArray(r.content)
            ? r.content
                .filter((p: any) => typeof p?.text === "string")
                .map((p: any) => p.text)
                .join("\n")
            : "";
      if (text.trim()) {
        discoveredCount++;
        completed = false;
        push("user", "prompt", text, ts);
      }
      continue;
    }
    if (
      r.type === "gemini" ||
      r.type === "assistant" ||
      r.role === "assistant" ||
      r.role === "model"
    ) {
      // Strictly exclude r.thoughts / reasoning blocks!
      if (Array.isArray(r.thoughts) && r.thoughts.length) omittedCount++;
      const model = typeof r.model === "string" ? r.model : undefined;
      const text =
        typeof r.content === "string"
          ? r.content
          : Array.isArray(r.content)
            ? r.content
                .filter(
                  (p: any) =>
                    p &&
                    !p.thought &&
                    typeof p.text === "string" &&
                    p.type !== "thinking",
                )
                .map((p: any) => p.text)
                .join("\n")
            : "";
      if (text.trim()) {
        discoveredCount++;
        completed = true;
        push("assistant", "reply", text, ts, model);
      }
      if (Array.isArray(r.toolCalls)) {
        for (const tc of r.toolCalls) {
          if (!tc || typeof tc !== "object") continue;
          discoveredCount++;
          const name = String(tc.name ?? "tool").slice(0, 160);
          const tcId = String(tc.id ?? "tc_" + (toolCalls.length + 1)).slice(
            0,
            160,
          );
          const summary = cleanText(
            name + (tc.args ? " " + JSON.stringify(tc.args).slice(0, 512) : ""),
          );
          redactedCount += summary.redacted;
          const status =
            tc.status === "error" || tc.status === "failed"
              ? "failed"
              : tc.status === "success" || tc.status === "completed"
                ? "completed"
                : "unknown";
          const m = push("tool", "tool", summary.text, ts, model, [
            {
              toolCallId: tcId,
              name,
              summary: summary.text.slice(0, 4096),
              status,
            },
          ]);
          toolCalls.push({
            toolCallId: tcId,
            messageId: m?.messageId,
            name,
            summary: summary.text.slice(0, 4096),
            status,
            timestamp: ts,
          });
          if (typeof tc.resultDisplay === "string" && tc.resultDisplay.trim()) {
            const res = cleanText(tc.resultDisplay);
            redactedCount += res.redacted;
            const rm = push(
              "tool",
              status === "failed" ? "error" : "result",
              res.text,
              ts,
              model,
            );
            toolResults.push({
              toolCallId: tcId,
              messageId: rm?.messageId,
              name,
              output: res.text,
              isError: status === "failed",
              timestamp: ts,
            });
          }
        }
      }
      continue;
    }
    omittedCount++;
  }
  if (!messages.length) return undefined;
  const firstPrompt = messages.find((m) => m.kind === "prompt");
  const title =
    firstPrompt?.content[0]?.type === "text"
      ? firstPrompt.content[0].text.split(/\r?\n/)[0].slice(0, 100)
      : "Gemini session " + sid.slice(0, 8);
  return {
    sessionId: sid,
    harness: "gemini",
    title,
    project,
    status: completed ? "completed" : "interrupted",
    messages,
    toolCalls,
    toolResults,
    terminalHistory: [],
    redactedCount,
    omittedCount,
    discoveredCount,
  };
}

export const geminiDiscoveryAdapter: DiscoveryAdapter = {
  harness: "gemini",
  list(projectFilter) {
    const base = join(
      process.env.GEMINI_HOME || join(homedir(), ".gemini"),
      "tmp",
    );
    const files = [
      ...walkFiles(base, ".jsonl", 4),
      ...walkFiles(base, ".json", 4),
    ].filter((f) => /session-[^\\/]+\.jsonl?$/i.test(f));
    const out: DiscoveredSession[] = [];
    for (const file of files) {
      const loaded = parseGeminiSession(file);
      if (!loaded) continue;
      if (!matchesProject(loaded.project, projectFilter)) continue;
      out.push({
        sessionId: loaded.sessionId,
        harness: "gemini",
        title: loaded.title,
        project: maskHome(loaded.project),
        messageCount: loaded.messages.length,
        lastActivity: loaded.messages.at(-1)?.timestamp ?? now(),
        status: loaded.status,
        compatibility: "Strategy C (Full context + MCP)",
        sourceRef: file,
      });
    }
    return out.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  },
  load(sessionId, projectFilter) {
    const base = join(
      process.env.GEMINI_HOME || join(homedir(), ".gemini"),
      "tmp",
    );
    const files = [
      ...walkFiles(base, ".jsonl", 4),
      ...walkFiles(base, ".json", 4),
    ].filter((f) => /session-[^\\/]+\.jsonl?$/i.test(f));
    for (const file of files) {
      const loaded = parseGeminiSession(file);
      if (
        loaded &&
        (loaded.sessionId === sessionId ||
          loaded.sessionId.startsWith(sessionId)) &&
        matchesProject(loaded.project, projectFilter)
      )
        return loaded;
    }
    throw Error("Gemini CLI session not found: " + sessionId);
  },
};

// --- GitHub Copilot CLI events.jsonl adapter (strictly allowlisted, read-only) ---
export function parseCopilotCliEvents(file: string): LoadedSession | undefined {
  const records = readJsonLines(file);
  if (!records.length) return undefined;
  const fallbackTs = statSync(file).mtime.toISOString();
  let sid = hash(file).slice(0, 16);
  let project = "";
  let model: string | undefined;
  let lastTs = fallbackTs;
  let completed = false;
  let redactedCount = 0;
  let omittedCount = 0;
  let discoveredCount = 0;
  const messages: MessageV2[] = [];
  const toolCalls: ToolCallRecordV2[] = [];
  const toolResults: ToolResultRecordV2[] = [];
  const terminalHistory: TerminalRecordV2[] = [];
  const shellCmds = new Map<
    string,
    { cmd: string; ts: string; msgId: string }
  >();
  let prevId: string | null = null;
  let seq = 0;

  const push = (
    role: RoleV2,
    kind: MessageV2["kind"],
    raw: string,
    ts: string,
    mName?: string,
    tcList: MessageV2["toolCalls"] = [],
    explicitId?: string,
  ) => {
    if (!raw || !raw.trim()) return;
    const c = cleanText(raw);
    redactedCount += c.redacted;
    const m = makeMessage({
      sid,
      seq: ++seq,
      id: explicitId,
      parentId: prevId,
      timestamp: ts,
      role,
      kind,
      harness: "copilot-cli",
      text: c.text,
      model: mName ?? model,
      sourceSessionId: sid,
      toolCalls: tcList,
      redacted: c.redacted,
    });
    prevId = m.messageId;
    messages.push(m);
    return m;
  };

  for (const r of records) {
    if (!r || typeof r !== "object") continue;
    const d = r.data ?? {};
    const ts = safeIso(r.timestamp ?? d.startTime, lastTs);
    lastTs = ts;
    // Strictly exclude system.message, instruction.update, reasoning fields, permissions, telemetry, hooks.
    if (r.type === "session.start") {
      if (typeof d.sessionId === "string") sid = d.sessionId;
      if (typeof d.selectedModel === "string") model = d.selectedModel;
      if (typeof (d.context?.gitRoot ?? d.context?.cwd) === "string")
        project = String(d.context.gitRoot ?? d.context.cwd);
      continue;
    }
    if (r.type === "user.message") {
      if (typeof d.content === "string" && d.content.trim()) {
        discoveredCount++;
        completed = false;
        push(
          "user",
          "prompt",
          d.content,
          ts,
          undefined,
          [],
          typeof d.messageId === "string" ? d.messageId : undefined,
        );
      }
      continue;
    }
    if (r.type === "assistant.message") {
      // Strictly ignore reasoningOpaque, reasoningText, encryptedContent, reasoningBlocks!
      if (
        d.reasoningText ||
        d.reasoningOpaque ||
        d.encryptedContent ||
        (Array.isArray(d.reasoningBlocks) && d.reasoningBlocks.length)
      )
        omittedCount++;
      const mName = typeof d.model === "string" ? d.model : model;
      const toolReqs: MessageV2["toolCalls"] = Array.isArray(d.toolRequests)
        ? d.toolRequests
            .filter((t: any) => t && typeof t.name === "string")
            .map((t: any, i: number) => ({
              toolCallId: String(
                t.toolCallId ?? t.id ?? `tc_${seq}_${i}`,
              ).slice(0, 160),
              name: String(t.name).slice(0, 160),
              summary: String(t.name).slice(0, 4096),
              status: "pending" as const,
            }))
        : [];
      if (typeof d.content === "string" && d.content.trim()) {
        discoveredCount++;
        push(
          "assistant",
          "reply",
          d.content,
          ts,
          mName,
          toolReqs,
          typeof d.messageId === "string" ? d.messageId : undefined,
        );
      }
      continue;
    }
    if (r.type === "tool.execution_start") {
      discoveredCount++;
      const tcId = String(d.toolCallId ?? "tc_" + (toolCalls.length + 1)).slice(
        0,
        160,
      );
      const name = String(d.toolName ?? "tool").slice(0, 160);
      const shellCmd =
        typeof d.shellToolInfo?.command === "string"
          ? d.shellToolInfo.command
          : typeof d.arguments?.command === "string"
            ? d.arguments.command
            : "";
      const summary = cleanText(
        shellCmd ? `${name}: ${shellCmd}` : d.toolTitle || name,
      );
      redactedCount += summary.redacted;
      const m = push("tool", "tool", summary.text, ts, d.model, [
        {
          toolCallId: tcId,
          name,
          summary: summary.text.slice(0, 4096),
          status: "pending",
        },
      ]);
      toolCalls.push({
        toolCallId: tcId,
        messageId: m?.messageId,
        name,
        summary: summary.text.slice(0, 4096),
        status: "pending",
        timestamp: ts,
      });
      if (shellCmd && m)
        shellCmds.set(tcId, {
          cmd: cleanText(shellCmd).text,
          ts,
          msgId: m.messageId,
        });
      continue;
    }
    if (r.type === "tool.execution_complete") {
      discoveredCount++;
      const tcId = String(d.toolCallId ?? "").slice(0, 160);
      const exitCode = Number.isInteger(d.shellExecution?.exitCode)
        ? Number(d.shellExecution.exitCode)
        : null;
      const ok = d.success === true && (exitCode === null || exitCode === 0);
      const rawOut =
        typeof d.result === "string"
          ? d.result
          : typeof d.result?.content === "string"
            ? d.result.content
            : typeof d.shellExecution?.output === "string"
              ? d.shellExecution.output
              : "";
      const out = cleanText(rawOut);
      redactedCount += out.redacted;
      if (out.text || exitCode !== null) {
        const text =
          out.text ||
          (exitCode !== null ? `Exit ${exitCode}` : ok ? "ok" : "failed");
        const rm = push("tool", ok ? "result" : "error", text, ts, d.model);
        toolResults.push({
          toolCallId: tcId || "tc_unknown",
          messageId: rm?.messageId,
          output: out.text,
          isError: !ok,
          exitCode,
          timestamp: ts,
        });
      }
      const cmdInfo = shellCmds.get(tcId);
      if (cmdInfo) {
        shellCmds.delete(tcId);
        terminalHistory.push({
          id: "term_" + (terminalHistory.length + 1),
          messageId: cmdInfo.msgId,
          command: cmdInfo.cmd.slice(0, 4096),
          output: out.text,
          exitCode,
          timestamp: ts,
        });
      }
      continue;
    }
    if (
      r.type === "assistant.turn_end" ||
      r.type === "session.shutdown" ||
      r.type === "session.task_complete"
    ) {
      completed = true;
      continue;
    }
    omittedCount++;
  }
  if (!messages.length) return undefined;
  const firstPrompt = messages.find((m) => m.kind === "prompt");
  const title =
    firstPrompt?.content[0]?.type === "text"
      ? firstPrompt.content[0].text.split(/\r?\n/)[0].slice(0, 100)
      : "Copilot CLI session " + sid.slice(0, 8);
  return {
    sessionId: sid,
    harness: "copilot-cli",
    title,
    project,
    status: completed ? "completed" : "interrupted",
    messages,
    toolCalls,
    toolResults,
    terminalHistory,
    redactedCount,
    omittedCount,
    discoveredCount,
  };
}

export const copilotCliDiscoveryAdapter: DiscoveryAdapter = {
  harness: "copilot-cli",
  list(projectFilter) {
    const base = join(
      process.env.COPILOT_HOME || join(homedir(), ".copilot"),
      "session-state",
    );
    const out: DiscoveredSession[] = [];
    for (const file of walkFiles(base, ".jsonl", 2)) {
      const loaded = parseCopilotCliEvents(file);
      if (!loaded) continue;
      if (!matchesProject(loaded.project, projectFilter)) continue;
      out.push({
        sessionId: loaded.sessionId,
        harness: "copilot-cli",
        title: loaded.title,
        project: maskHome(loaded.project),
        messageCount: loaded.messages.length,
        lastActivity: loaded.messages.at(-1)?.timestamp ?? now(),
        status: loaded.status,
        compatibility: "Strategy C (Full context + MCP)",
        sourceRef: file,
      });
    }
    return out.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  },
  load(sessionId, projectFilter) {
    const base = join(
      process.env.COPILOT_HOME || join(homedir(), ".copilot"),
      "session-state",
    );
    for (const file of walkFiles(base, ".jsonl", 2)) {
      const loaded = parseCopilotCliEvents(file);
      if (
        loaded &&
        (loaded.sessionId === sessionId ||
          loaded.sessionId.startsWith(sessionId)) &&
        matchesProject(loaded.project, projectFilter)
      )
        return loaded;
    }
    throw Error("Copilot CLI session not found: " + sessionId);
  },
};

const registry = new Map<ExtendedHarness, DiscoveryAdapter>([
  ["codex", codexDiscoveryAdapter],
  ["claude", claudeDiscoveryAdapter],
  ["opencode", opencodeDiscoveryAdapter],
  ["copilot", copilotDiscoveryAdapter],
  ["antigravity", antigravityDiscoveryAdapter],
  ["cursor", cursorDiscoveryAdapter],
  ["gemini", geminiDiscoveryAdapter],
  ["copilot-cli", copilotCliDiscoveryAdapter],
]);

export function registerDiscoveryAdapter(adapter: DiscoveryAdapter) {
  registry.set(adapter.harness, adapter);
}

export function discoverSessions(opts: {
  from?: ExtendedHarness;
  project?: string;
  query?: string;
  limit?: number;
}): DiscoveredSession[] {
  const targets = opts.from
    ? [registry.get(opts.from)].filter((x): x is DiscoveryAdapter => !!x)
    : [...registry.values()];
  const q = opts.query?.toLowerCase();
  const rows: DiscoveredSession[] = [];
  for (const adapter of targets) {
    try {
      rows.push(...adapter.list(opts.project));
    } catch {}
  }
  return rows
    .filter(
      (s) =>
        !q ||
        s.title.toLowerCase().includes(q) ||
        s.sessionId.toLowerCase().includes(q) ||
        s.harness.toLowerCase().includes(q) ||
        s.project.toLowerCase().includes(q),
    )
    .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity))
    .slice(0, opts.limit ?? 50);
}

export function loadDiscoveredSession(
  from: ExtendedHarness,
  sessionId: string,
  project?: string,
): LoadedSession {
  const adapter = registry.get(from);
  ensure(
    adapter,
    `No read-only discovery adapter registered for harness "${from}"`,
  );
  return adapter.load(sessionId, project);
}
