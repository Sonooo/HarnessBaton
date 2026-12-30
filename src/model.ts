import { z } from "zod";
import { createHash } from "node:crypto";
export const harness = z.enum([
  "codex",
  "claude",
  "antigravity",
  "copilot",
  "opencode",
  "manual",
]);
export type Harness = z.infer<typeof harness>;
export const extendedHarness = z.enum([
  "codex",
  "claude",
  "antigravity",
  "copilot",
  "opencode",
  "cursor",
  "gemini",
  "copilot-cli",
  "manual",
]);
export type ExtendedHarness = z.infer<typeof extendedHarness>;
export const roleV2 = z.enum(["user", "assistant", "tool", "system_note"]);
export type RoleV2 = z.infer<typeof roleV2>;
export const contentPartV2 = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string().max(32768) }),
  z.strictObject({
    type: z.literal("code"),
    language: z.string().max(64).optional(),
    text: z.string().max(32768),
  }),
  z.strictObject({
    type: z.literal("file_ref"),
    path: z.string().max(240),
    summary: z.string().max(512).optional(),
  }),
  z.strictObject({
    type: z.literal("attachment"),
    id: z.string().max(120),
    path: z.string().max(240),
    mime: z.string().max(120),
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    type: z.literal("image"),
    id: z.string().max(120),
    path: z.string().max(240),
    mime: z.string().max(120),
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
]);
export type ContentPartV2 = z.infer<typeof contentPartV2>;
export const toolCallRecordV2 = z.strictObject({
  toolCallId: z.string().max(160),
  messageId: z.string().max(160).optional(),
  name: z.string().max(160),
  summary: z.string().max(4096),
  status: z.enum(["pending", "completed", "failed", "unknown"]),
  exitCode: z.number().int().nullable().optional(),
  timestamp: z.iso.datetime(),
});
export type ToolCallRecordV2 = z.infer<typeof toolCallRecordV2>;
export const toolResultRecordV2 = z.strictObject({
  toolCallId: z.string().max(160),
  messageId: z.string().max(160).optional(),
  name: z.string().max(160).optional(),
  output: z.string().max(32768),
  isError: z.boolean(),
  exitCode: z.number().int().nullable().optional(),
  timestamp: z.iso.datetime(),
});
export type ToolResultRecordV2 = z.infer<typeof toolResultRecordV2>;
export const terminalRecordV2 = z.strictObject({
  id: z.string().max(160),
  messageId: z.string().max(160).optional(),
  command: z.string().max(4096),
  output: z.string().max(32768),
  exitCode: z.number().int().nullable(),
  timestamp: z.iso.datetime(),
});
export type TerminalRecordV2 = z.infer<typeof terminalRecordV2>;
export const messageV2 = z.strictObject({
  schemaVersion: z.literal("2.0"),
  messageId: z.string().max(160),
  sessionId: z.string().max(160),
  parentMessageId: z.string().max(160).nullable(),
  sequence: z.number().int().positive(),
  timestamp: z.iso.datetime(),
  role: roleV2,
  kind: z.enum([
    "prompt",
    "reply",
    "plan",
    "decision",
    "task",
    "done",
    "tool",
    "result",
    "test",
    "error",
    "note",
    "stop",
  ]),
  sourceHarness: extendedHarness,
  content: z.array(contentPartV2),
  attachments: z.array(
    z.strictObject({
      id: z.string().max(120),
      path: z.string().max(240),
      mime: z.string().max(120),
      bytes: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  ),
  toolCalls: z.array(
    z.strictObject({
      toolCallId: z.string().max(160),
      name: z.string().max(160),
      summary: z.string().max(4096),
      status: z.enum(["pending", "completed", "failed", "unknown"]),
    }),
  ),
  metadata: z.record(z.string(), z.unknown()),
  model: z.string().max(160).optional(),
  sourceSessionId: z.string().max(160).optional(),
  redactionCount: z.number().int().nonnegative().optional(),
  missingEvent: z.boolean().optional(),
  evidenceRef: z.string().max(240).optional(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type MessageV2 = z.infer<typeof messageV2>;
export const sessionMetaV2 = z.strictObject({
  schemaVersion: z.literal("2.0"),
  sessionId: z.string().max(160),
  parentSessionId: z.string().max(160).nullable(),
  originHarness: extendedHarness,
  title: z.string().max(240),
  projectHash: z.string().regex(/^[a-f0-9]{64}$/),
  branch: z.string().max(256),
  base: z.string().regex(/^([a-f0-9]{40}|[a-f0-9]{64})$/),
  created: z.iso.datetime(),
  updated: z.iso.datetime(),
  status: z.enum(["active", "interrupted", "completed"]),
  harnessesUsed: z.array(extendedHarness),
  branches: z.array(z.string().max(160)),
  lineage: z.array(
    z.strictObject({
      sessionId: z.string().max(160),
      harness: extendedHarness,
      timestamp: z.iso.datetime(),
      reason: z.string().max(240),
    }),
  ),
  renames: z
    .array(
      z.strictObject({ from: z.string().max(240), to: z.string().max(240) }),
    )
    .optional(),
});
export type SessionMetaV2 = z.infer<typeof sessionMetaV2>;
export const manifestV2 = z.strictObject({
  format: z.literal("harnessbaton/2"),
  schemaVersion: z.literal("2.0"),
  requires: z.literal("git-binary-patch/1"),
  id: z.uuid(),
  session: z.string().max(160),
  parent: z.string().max(160).nullable(),
  created: z.iso.datetime(),
  updated: z.iso.datetime(),
  incomplete: z.boolean(),
  messages: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  toolResults: z.number().int().nonnegative(),
  terminalEntries: z.number().int().nonnegative(),
  attachments: z.number().int().nonnegative(),
  redactedCount: z.number().int().nonnegative(),
  missingEvents: z.number().int().nonnegative(),
  encrypted: z.boolean(),
  compatibility: z.strictObject({
    sourceHarness: extendedHarness,
    strategy: z.enum(["A", "B", "C", "D"]),
    uiVisibleHistory: z.boolean(),
    modelContextAvailable: z.boolean(),
    notes: z.array(z.string().max(240)),
  }),
});
export type ManifestV2 = z.infer<typeof manifestV2>;
export type BundleV2 = {
  manifest: ManifestV2;
  session: SessionMetaV2;
  messages: MessageV2[];
  toolCalls: ToolCallRecordV2[];
  toolResults: ToolResultRecordV2[];
  terminalHistory: TerminalRecordV2[];
  state: z.infer<typeof workspace>;
  files: Files;
  context: Record<string, unknown>;
  timeline: Array<Record<string, unknown>>;
};
export type MigrationStrategy = "A" | "B" | "C" | "D";
export type MigrationReport = {
  id: string;
  created: string;
  sessionId: string;
  checkpointId: string;
  sourceHarness: ExtendedHarness;
  destinationHarness: ExtendedHarness;
  strategy: MigrationStrategy;
  strategyLabel: string;
  nativeUiHistory: boolean;
  modelContextAvailable: boolean;
  searchableHistory: boolean;
  messagesDiscovered: number;
  messagesCaptured: number;
  messagesRestored: number;
  messagesOmitted: number;
  redactedCount: number;
  toolCalls: number;
  modifiedFiles: number;
  pendingTasks: number;
  decisions: number;
  attachmentsPreserved: number;
  attachmentsExcluded: number;
  workspaceIntegrity: string;
  workspaceReused: boolean;
  contextBudgetTokens: number;
  initialContextTokens: number;
  unsupportedFeatures: string[];
  recommendedActions: string[];
  applied: boolean;
  launched: boolean;
  artifactsWritten: string[];
};
export function estimateTokens(text: string) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}
export function redactWithStats(s: string) {
  const out = redact(s);
  if (out === s) return { text: out, count: 0 };
  const matches = out.match(/\[(?:redacted|removed)\]/g)?.length ?? 1;
  return { text: out, count: matches };
}
export function messageHash(m: {
  role: string;
  kind: string;
  sourceHarness: string;
  content: ContentPartV2[];
  timestamp?: string;
}) {
  return hash(
    JSON.stringify({
      role: m.role,
      kind: m.kind,
      sourceHarness: m.sourceHarness,
      content: m.content,
    }),
  );
}
export const event = z.strictObject({
  kind: z.enum([
    "prompt",
    "reply",
    "plan",
    "decision",
    "task",
    "done",
    "tool",
    "result",
    "test",
    "error",
    "note",
    "stop",
  ]),
  text: z.string().max(32768),
  at: z.iso.datetime(),
  source: harness,
  session: z.string().max(160).optional(),
  model: z.string().max(160).optional(),
});
export type Event = z.infer<typeof event>;
export const workspace = z.strictObject({
  base: z.string().regex(/^([a-f0-9]{40}|[a-f0-9]{64})$/),
  branch: z.string().max(256),
  staged: z.array(z.string()),
  unstaged: z.array(z.string()),
  untracked: z.array(z.string()),
  instructions: z.array(z.string()),
});
export const manifest = z.strictObject({
  format: z.literal("harnessbaton/1"),
  requires: z.literal("git-binary-patch/1"),
  id: z.uuid(),
  session: z.uuid(),
  parent: z.uuid().nullable(),
  created: z.iso.datetime(),
  incomplete: z.boolean(),
  events: z.number().int().nonnegative(),
  checksums: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
});
export type Files = Record<string, Buffer>;
export type Snapshot = { state: z.infer<typeof workspace>; files: Files };
export type RecordSet = Snapshot & {
  meta: z.infer<typeof manifest>;
  events: Event[];
};
export const hash = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
export const now = () => new Date().toISOString();
export function ensure(ok: unknown, msg: string): asserts ok {
  if (!ok) throw Error(msg);
}
export function redact(s: string) {
  return s
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(
      /<(think|thinking|reasoning|system|developer|analysis)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,
      "[removed]",
    )
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      "[removed]",
    )
    .replace(
      /((?:https?|postgres(?:ql)?|mysql|mariadb|rediss?|mongodb(?:\+srv)?|amqps?|ftp|ssh):\/\/)[^\s/]+@/gi,
      "$1[redacted]@",
    )
    .replace(
      /\b(?:sk-[\w-]{8,}|gh[pousr]_\w{8,}|github_pat_\w+|npm_\w{20,}|AIza[\w-]{20,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]+|eyJ[\w-]+\.[\w.-]+)\b/g,
      "[redacted]",
    )
    .replace(
      /((?:\b[\w-]*(?:token|password|passwd|secret|api[_-]?key|authorization|cookie|credential)[\w-]*["']?\s*[:=]\s*|bearer\s+|--(?:password|token|api-key)\s+))(?!\[redacted\])[^\n]+/gi,
      "$1[redacted]",
    );
}
export function safe(p: string) {
  ensure(
    p.length <= 240 &&
      p
        .split("/")
        .every(
          (x) =>
            /^[a-zA-Z0-9_.@+ -]+$/.test(x) &&
            !/[. ]$/.test(x) &&
            !/^(\.git|\.gitattributes|\.gitmodules|\.env|\.ssh|\.aws|\.npmrc|\.netrc|\.codex|\.claude|\.agents|\.vscode|\.opencode|\.github|con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(
              x,
            ) &&
            !/(credentials?(?:\..+)?|secrets?(?:\..+)?|id_rsa|id_ed25519|\.(pem|key|pfx|p12|kdbx|sqlite|zip|tgz))$/i.test(
              x,
            ),
        ) &&
      redact(p) === p,
    "Unsafe or sensitive path",
  );
  return p;
}
export function publicBytes(b: Buffer, binary = false) {
  ensure(b.length <= 8 * 1024 * 1024, "File too large");
  const s = b.toString();
  ensure(
    (binary || (!s.includes("\0") && Buffer.from(s).equals(b))) &&
      redact(s.replace(/[\r\x00-\x08\x0b-\x1f\x7f]/g, "")) ===
        s.replace(/[\r\x00-\x08\x0b-\x1f\x7f]/g, ""),
    "Sensitive or unsupported content blocked",
  );
}
