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
