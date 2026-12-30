import { zipSync } from "fflate";
import { randomUUID } from "node:crypto";
import {
  ensure,
  hash,
  manifestV2,
  messageV2,
  now,
  publicBytes,
  redact,
  sessionMetaV2,
  toolCallRecordV2,
  toolResultRecordV2,
  terminalRecordV2,
  workspace,
  type BundleV2,
  type Files,
  type RecordSet,
  type ExtendedHarness,
} from "./model.js";
import { validate } from "./git.js";
import { unpack as unpackV1 } from "./bundle.js";
import { eventToMessageV2 } from "./store.js";
import {
  buildContextIndex,
  renderContextMarkdown,
  renderHandoffV2,
} from "./context.js";
import { decryptBundle, encryptBundle, isEncryptedBundle } from "./crypto.js";
import { STRATEGY_LABELS } from "./registry.js";

export const limitV2 = 64 * 1024 * 1024;
const json = (v: unknown) => Buffer.from(JSON.stringify(v, null, 2) + "\n");
const jsonl = (rows: unknown[]) =>
  Buffer.from(rows.map((r) => JSON.stringify(r) + "\n").join(""));

export function upgradeV1ToV2(r: RecordSet): BundleV2 {
  const messages = [];
  let prev: string | null = null;
  for (let i = 0; i < r.events.length; i++) {
    const m = eventToMessageV2(r.events[i], r.meta.session, i + 1, prev);
    prev = m.messageId;
    messages.push(m);
  }
  const origin = (r.events[0]?.source ?? "manual") as ExtendedHarness;
  const title =
    r.events
      .find((e) => e.kind === "prompt")
      ?.text.split(/\r?\n/)[0]
      .slice(0, 120) || "Session " + r.meta.session.slice(0, 8);
  const { index, activeMessages } = buildContextIndex({
    messages,
    state: r.state,
  });
  const session = sessionMetaV2.parse({
    schemaVersion: "2.0",
    sessionId: r.meta.session,
    parentSessionId: r.meta.parent,
    originHarness: origin,
    title,
    projectHash: hash("v1-upgrade:" + r.meta.session),
    branch: r.state.branch,
    base: r.state.base,
    created: r.events[0]?.at ?? r.meta.created,
    updated: r.events.at(-1)?.at ?? r.meta.created,
    status: r.meta.incomplete ? "interrupted" : "completed",
    harnessesUsed: [
      ...new Set(r.events.map((e) => e.source as ExtendedHarness)),
    ],
    branches: [],
    lineage: [
      {
        sessionId: r.meta.session,
        harness: origin,
        timestamp: r.meta.created,
        reason: "upgraded-from-v1",
      },
    ],
  });
  const timeline = messages.map((m) => ({
    seq: m.sequence,
    messageId: m.messageId,
    timestamp: m.timestamp,
    harness: m.sourceHarness,
    role: m.role,
    kind: m.kind,
  }));
  return {
    manifest: manifestV2.parse({
      format: "harnessbaton/2",
      schemaVersion: "2.0",
      requires: "git-binary-patch/1",
      id: r.meta.id,
      session: r.meta.session,
      parent: r.meta.parent,
      created: r.meta.created,
      updated: session.updated,
      incomplete: r.meta.incomplete,
      messages: messages.length,
      toolCalls: 0,
      toolResults: 0,
      terminalEntries: 0,
      attachments: 0,
      redactedCount: 0,
      missingEvents: 0,
      encrypted: false,
      compatibility: {
        sourceHarness: origin,
        strategy: "C",
        uiVisibleHistory: false,
        modelContextAvailable: true,
        notes: [
          "Upgraded from harnessbaton/1; original event order and Git state preserved.",
        ],
      },
    }),
    session,
    messages,
    toolCalls: [],
    toolResults: [],
    terminalHistory: [],
    state: r.state,
    files: r.files,
    context: { ...index, activeCount: activeMessages.length },
    timeline,
  };
}

export function buildBundleEntriesV2(b: BundleV2): Files {
  const { index, activeMessages } = buildContextIndex({
    messages: b.messages,
    toolCalls: b.toolCalls,
    toolResults: b.toolResults,
    terminalHistory: b.terminalHistory,
    state: b.state,
  });
  const strategyLabel = STRATEGY_LABELS[b.manifest.compatibility.strategy];
  const decisions =
    index.decisions
      .map(
        (d) =>
          `- [${d.messageId} #${d.seq}] ${JSON.stringify(d.text).replaceAll("<", "\\u003c")}`,
      )
      .join("\n") || "None recorded";
  const entries: Files = {
    ...b.files,
    "session.json": json(b.session),
    "conversation.jsonl": jsonl(b.messages),
    "context.json": json(index),
    "timeline.jsonl": jsonl(b.timeline),
    "tool-calls.jsonl": jsonl(b.toolCalls),
    "tool-results.jsonl": jsonl(b.toolResults),
    "terminal-history.jsonl": jsonl(b.terminalHistory),
    "tasks.json": json({
      pending: index.pendingTasks,
      completed: index.completedTasks,
    }),
    "decisions.md": Buffer.from(decisions + "\n"),
    "tests.json": json(index.tests),
    "workspace.json": json(b.state),
    "CONTEXT.md": Buffer.from(
      renderContextMarkdown({
        session: b.session,
        index,
        activeMessages,
        state: b.state,
        strategyLabel,
      }),
    ),
    "HANDOFF.md": Buffer.from(
      renderHandoffV2({
        session: b.session,
        checkpointId: b.manifest.id,
        index,
        activeMessages,
        state: b.state,
        strategyLabel,
      }),
    ),
    "manifest.json": json(b.manifest),
  };
  // Include empty directory placeholder metadata in snapshots/ if none exist.
  if (!Object.keys(entries).some((k) => k.startsWith("snapshots/"))) {
    entries["snapshots/index.json"] = json({
      checkpointId: b.manifest.id,
      base: b.state.base,
      branch: b.state.branch,
      stagedFiles: b.state.staged.length,
      unstagedFiles: b.state.unstaged.length,
      untrackedFiles: b.state.untracked.length,
    });
  }
  const checksums = Object.fromEntries(
    Object.entries(entries)
      .sort(([a], [bName]) => a.localeCompare(bName))
      .map(([k, buf]) => [k, hash(buf)]),
  );
  entries["checksums.json"] = json(checksums);
  return entries;
}

export function packV2(b: BundleV2, passphrase?: string): Buffer {
  manifestV2.parse(b.manifest);
  sessionMetaV2.parse(b.session);
  workspace.parse(b.state);
  const workspaceFiles: Files = {};
  for (const [k, v] of Object.entries(b.files))
    if (
      k === "staged.patch" ||
      k === "unstaged.patch" ||
      k.startsWith("artifacts/")
    )
      workspaceFiles[k] = v;
  validate({ state: b.state, files: workspaceFiles });
  const entries = buildBundleEntriesV2(b);
  const keys = Object.keys(entries);
  ensure(
    keys.length <= 2048 &&
      Object.values(entries).reduce((n, buf) => n + buf.length, 0) <
        limitV2 - 524288,
    "V2 bundle too large",
  );
  const ordered: Files = {};
  for (const k of keys.sort((a, z) => a.localeCompare(z)))
    ordered[k] = entries[k];
  const raw = Buffer.from(
    zipSync(ordered, { level: 0, mtime: new Date(2000, 0, 1) }),
  );
  return passphrase ? encryptBundle(raw, passphrase) : raw;
}

function readZipEntries(b: Buffer): Files {
  ensure(b.length <= limitV2, "Oversized archive");
  const files: Files = Object.create(null);
  let i = 0;
  while (i + 30 <= b.length && b.readUInt32LE(i) === 0x04034b50) {
    const n = b.readUInt32LE(i + 18),
      len = b.readUInt16LE(i + 26);
    ensure(
      b.readUInt16LE(i + 8) === 0 &&
        b.readUInt16LE(i + 28) === 0 &&
        n === b.readUInt32LE(i + 22) &&
        i + 30 + len + n <= b.length &&
        Object.keys(files).length < 2048,
      "Invalid ZIP entry",
    );
    const k = b.toString("utf8", i + 30, i + 30 + len);
    ensure(
      /^[a-zA-Z0-9_.@+ /-]{1,300}$/.test(k) &&
        !k.startsWith("/") &&
        !k.split("/").includes("..") &&
        !Object.hasOwn(files, k),
      "Unsafe archive entry",
    );
    i += 30 + len;
    files[k] = b.subarray(i, i + n);
    i += n;
  }
  ensure(Object.keys(files).length > 0, "Empty or invalid archive");
  return files;
}

export function unpackV2(b: Buffer): BundleV2 {
  const files = readZipEntries(b);
  ensure(
    files["manifest.json"] && files["checksums.json"] && files["session.json"],
    "Incomplete v2 archive",
  );
  const meta = manifestV2.parse(
    JSON.parse(files["manifest.json"].toString("utf8")),
  );
  const checksums = JSON.parse(
    files["checksums.json"].toString("utf8"),
  ) as Record<string, string>;
  const expectedEntries = Object.keys(files).filter(
    (k) => k !== "checksums.json",
  );
  ensure(
    expectedEntries.length === Object.keys(checksums).length &&
      expectedEntries.every((k) => checksums[k] === hash(files[k])),
    "Checksum mismatch in v2 archive",
  );
  const session = sessionMetaV2.parse(
    JSON.parse(files["session.json"].toString("utf8")),
  );
  const state = workspace.parse(
    JSON.parse(files["workspace.json"].toString("utf8")),
  );
  const parseJsonl = <T>(
    k: string,
    schema: { parse: (v: unknown) => T },
  ): T[] => {
    if (!files[k]) return [];
    const raw = files[k].toString("utf8");
    if (!raw) return [];
    const lines = raw.split("\n");
    ensure(lines.pop() === "", `Invalid JSONL terminator in ${k}`);
    ensure(lines.length <= 100000, `Too many entries in ${k}`);
    return lines.map((l) => schema.parse(JSON.parse(l)));
  };
  const messages = parseJsonl("conversation.jsonl", messageV2);
  ensure(messages.length === meta.messages, "Message count mismatch");
  for (const m of messages) {
    for (const part of m.content) {
      if (part.type === "text" || part.type === "code")
        ensure(
          redact(part.text) === part.text,
          "Sensitive content in v2 message",
        );
    }
  }
  const toolCalls = parseJsonl("tool-calls.jsonl", toolCallRecordV2);
  const toolResults = parseJsonl("tool-results.jsonl", toolResultRecordV2);
  const terminalHistory = parseJsonl(
    "terminal-history.jsonl",
    terminalRecordV2,
  );
  const timeline = (files["timeline.jsonl"]?.toString("utf8") || "")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const data: Files = {};
  for (const [k, v] of Object.entries(files))
    if (
      k === "staged.patch" ||
      k === "unstaged.patch" ||
      k.startsWith("artifacts/") ||
      k.startsWith("attachments/") ||
      k.startsWith("snapshots/")
    ) {
      publicBytes(v, true);
      data[k] = v;
    }
  const workspaceOnly: Files = {};
  for (const [k, v] of Object.entries(data))
    if (
      k === "staged.patch" ||
      k === "unstaged.patch" ||
      k.startsWith("artifacts/")
    )
      workspaceOnly[k] = v;
  validate({ state, files: workspaceOnly });
  return {
    manifest: meta,
    session,
    messages,
    toolCalls,
    toolResults,
    terminalHistory,
    state,
    files: data,
    context: JSON.parse(files["context.json"].toString("utf8")),
    timeline,
  };
}

export function unpackAny(
  raw: Buffer,
  passphrase?: string,
):
  | { version: 1; v1: RecordSet; v2: BundleV2; encrypted: boolean }
  | { version: 2; v2: BundleV2; encrypted: boolean } {
  const encrypted = isEncryptedBundle(raw);
  const buf = encrypted ? decryptBundle(raw, passphrase ?? "") : raw;
  const files = readZipEntries(buf);
  ensure(files["manifest.json"], "Missing manifest.json");
  const m = JSON.parse(files["manifest.json"].toString("utf8"));
  if (m.format === "harnessbaton/2") {
    return { version: 2, v2: unpackV2(buf), encrypted };
  }
  if (m.format === "harnessbaton/1") {
    const v1 = unpackV1(buf);
    return { version: 1, v1, v2: upgradeV1ToV2(v1), encrypted };
  }
  throw Error("Unsupported HarnessBaton bundle format: " + String(m.format));
}

export function createBundleV2FromStore(params: {
  sessionId: string;
  checkpointId: string;
  session: BundleV2["session"];
  messages: BundleV2["messages"];
  toolCalls: BundleV2["toolCalls"];
  toolResults: BundleV2["toolResults"];
  terminalHistory: BundleV2["terminalHistory"];
  state: BundleV2["state"];
  files: Files;
  encrypted?: boolean;
}): BundleV2 {
  const { index } = buildContextIndex({
    messages: params.messages,
    toolCalls: params.toolCalls,
    toolResults: params.toolResults,
    terminalHistory: params.terminalHistory,
    state: params.state,
  });
  const redactedCount = params.messages.reduce(
    (n, m) => n + (m.redactionCount ?? 0),
    0,
  );
  const missingEvents = params.messages.filter((m) => m.missingEvent).length;
  return {
    manifest: manifestV2.parse({
      format: "harnessbaton/2",
      schemaVersion: "2.0",
      requires: "git-binary-patch/1",
      id: params.checkpointId || randomUUID(),
      session: params.sessionId,
      parent: params.session.parentSessionId,
      created: now(),
      updated: params.session.updated,
      incomplete: params.session.status !== "completed",
      messages: params.messages.length,
      toolCalls: params.toolCalls.length,
      toolResults: params.toolResults.length,
      terminalEntries: params.terminalHistory.length,
      attachments: Object.keys(params.files).filter((k) =>
        k.startsWith("attachments/"),
      ).length,
      redactedCount,
      missingEvents,
      encrypted: !!params.encrypted,
      compatibility: {
        sourceHarness: params.session.originHarness,
        strategy: "C",
        uiVisibleHistory: false,
        modelContextAvailable: true,
        notes: [
          "Full redacted conversation transcript and FTS5-indexable structure included.",
        ],
      },
    }),
    session: params.session,
    messages: params.messages,
    toolCalls: params.toolCalls,
    toolResults: params.toolResults,
    terminalHistory: params.terminalHistory,
    state: params.state,
    files: params.files,
    context: index,
    timeline: params.messages.map((m) => ({
      seq: m.sequence,
      messageId: m.messageId,
      timestamp: m.timestamp,
      harness: m.sourceHarness,
      role: m.role,
      kind: m.kind,
    })),
  };
}
