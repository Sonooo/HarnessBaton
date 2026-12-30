import { DatabaseSync } from "node:sqlite";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import {
  ensure,
  hash,
  now,
  messageHash,
  type RecordSet,
  type Event,
  type ExtendedHarness,
  type MessageV2,
  type SessionMetaV2,
  type ToolCallRecordV2,
  type ToolResultRecordV2,
  type TerminalRecordV2,
  type MigrationReport,
  type RoleV2,
} from "./model.js";
import { snapshot } from "./git.js";
import { seal, pack } from "./bundle.js";

function eventToRole(kind: Event["kind"]): RoleV2 {
  if (kind === "prompt" || kind === "decision" || kind === "done")
    return "user";
  if (kind === "tool" || kind === "result" || kind === "test") return "tool";
  if (kind === "note" || kind === "stop" || kind === "error")
    return "system_note";
  return "assistant";
}

export function eventToMessageV2(
  e: Event,
  sid: string,
  seq: number,
  parentMessageId: string | null,
): MessageV2 {
  const role = eventToRole(e.kind);
  const content = [{ type: "text" as const, text: e.text }];
  const messageId =
    "msg_" +
    String(seq).padStart(4, "0") +
    "_" +
    hash(sid + ":" + seq + ":" + e.text).slice(0, 8);
  return {
    schemaVersion: "2.0",
    messageId,
    sessionId: sid,
    parentMessageId,
    sequence: seq,
    timestamp: e.at,
    role,
    kind: e.kind,
    sourceHarness: e.source,
    content,
    attachments: [],
    toolCalls:
      e.kind === "tool"
        ? [
            {
              toolCallId: "tc_" + seq,
              name: e.text.split(/\s+/)[0].slice(0, 64) || "tool",
              summary: e.text.slice(0, 4096),
              status: "unknown",
            },
          ]
        : [],
    metadata: {},
    ...(e.model ? { model: e.model } : {}),
    ...(e.session ? { sourceSessionId: e.session } : {}),
    contentHash: messageHash({
      role,
      kind: e.kind,
      sourceHarness: e.source,
      content,
    }),
  };
}

function messageText(m: MessageV2) {
  return m.content
    .map((p) =>
      p.type === "text" || p.type === "code"
        ? p.text
        : p.type === "file_ref"
          ? p.path + (p.summary ? " " + p.summary : "")
          : p.path,
    )
    .join("\n");
}

export function safeFtsQuery(raw: string) {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-zA-Z0-9_.-]/g, ""))
    .filter((t) => t.length > 0)
    .slice(0, 12);
  if (!tokens.length) return "";
  return tokens.map((t) => `"${t}"`).join(" ");
}

function pidAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === "EPERM";
  }
}

export class Store {
  db: DatabaseSync;
  constructor(
    public root: string,
    init = false,
  ) {
    const dir = join(
      process.env.HARNESSBATON_HOME || join(homedir(), ".harnessbaton"),
      hash(root),
    );
    const file = join(dir, "sessions.sqlite");
    ensure(
      init || existsSync(file),
      "Run agent-session init in this Git project first",
    );
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS managed(target TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS points(id TEXT PRIMARY KEY, sid TEXT, meta TEXT, state TEXT, refs TEXT, imported INTEGER); CREATE TABLE IF NOT EXISTS logs(sid TEXT, seq INTEGER, body TEXT, PRIMARY KEY(sid,seq)); CREATE TABLE IF NOT EXISTS blobs(hash TEXT PRIMARY KEY, data BLOB);",
    );
    this.ensureSchemaV2();
  }
  private ensureSchemaV2() {
    const row = this.db.prepare("PRAGMA user_version").get() as
      { user_version: number } | undefined;
    const version = Number(row?.user_version ?? 0);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions(
        sid TEXT PRIMARY KEY,
        parent_sid TEXT,
        title TEXT,
        origin_harness TEXT,
        status TEXT,
        created TEXT,
        updated TEXT,
        base TEXT,
        branch TEXT,
        meta TEXT
      );
      CREATE TABLE IF NOT EXISTS messages(
        sid TEXT,
        seq INTEGER,
        message_id TEXT,
        parent_message_id TEXT,
        role TEXT,
        kind TEXT,
        source_harness TEXT,
        timestamp TEXT,
        content_hash TEXT,
        body TEXT,
        PRIMARY KEY(sid, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_messages_hash ON messages(sid, content_hash);
      CREATE INDEX IF NOT EXISTS idx_messages_id ON messages(sid, message_id);
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        sid UNINDEXED,
        message_id UNINDEXED,
        seq UNINDEXED,
        role UNINDEXED,
        kind UNINDEXED,
        text
      );
      CREATE TABLE IF NOT EXISTS tool_calls(
        sid TEXT,
        tool_call_id TEXT,
        message_id TEXT,
        name TEXT,
        status TEXT,
        exit_code INTEGER,
        body TEXT,
        PRIMARY KEY(sid, tool_call_id)
      );
      CREATE TABLE IF NOT EXISTS tool_results(
        sid TEXT,
        seq INTEGER,
        tool_call_id TEXT,
        message_id TEXT,
        is_error INTEGER,
        exit_code INTEGER,
        body TEXT,
        PRIMARY KEY(sid, seq)
      );
      CREATE TABLE IF NOT EXISTS terminal_history(
        sid TEXT,
        seq INTEGER,
        message_id TEXT,
        command TEXT,
        exit_code INTEGER,
        output TEXT,
        timestamp TEXT,
        PRIMARY KEY(sid, seq)
      );
      CREATE TABLE IF NOT EXISTS migration_reports(
        id TEXT PRIMARY KEY,
        sid TEXT,
        from_harness TEXT,
        to_harness TEXT,
        strategy TEXT,
        created TEXT,
        body TEXT
      );
      CREATE TABLE IF NOT EXISTS session_locks(
        sid TEXT PRIMARY KEY,
        holder TEXT,
        pid INTEGER,
        acquired_at TEXT,
        expires_at INTEGER
      );
    `);
    if (version < 2) {
      this.migrateFromV1();
      this.db.exec("PRAGMA user_version=2");
    }
  }
  private migrateFromV1() {
    const sids = this.db
      .prepare("SELECT DISTINCT sid FROM points")
      .all() as Array<{ sid: string }>;
    for (const { sid } of sids) {
      const exists = this.db
        .prepare("SELECT 1 FROM sessions WHERE sid=?")
        .get(sid);
      if (exists) continue;
      const latest = this.db
        .prepare(
          "SELECT meta, state FROM points WHERE sid=? ORDER BY rowid DESC LIMIT 1",
        )
        .get(sid) as { meta: string; state: string } | undefined;
      if (!latest) continue;
      const meta = JSON.parse(latest.meta);
      const state = JSON.parse(latest.state);
      const logRows = this.db
        .prepare("SELECT seq, body FROM logs WHERE sid=? ORDER BY seq")
        .all(sid) as Array<{ seq: number; body: string }>;
      const events = logRows.map((r) => JSON.parse(r.body) as Event);
      const msgs: MessageV2[] = [];
      let prev: string | null = null;
      events.forEach((e, idx) => {
        const m = eventToMessageV2(e, sid, idx + 1, prev);
        prev = m.messageId;
        msgs.push(m);
      });
      const origin = (events[0]?.source ?? "manual") as ExtendedHarness;
      const title =
        events
          .find((e) => e.kind === "prompt")
          ?.text.split(/\r?\n/)[0]
          .slice(0, 120) || "Session " + sid.slice(0, 8);
      const status = meta.incomplete ? "interrupted" : "completed";
      const harnessesUsed = [
        ...new Set(events.map((e) => e.source as ExtendedHarness)),
      ];
      const sessionMeta: SessionMetaV2 = {
        schemaVersion: "2.0",
        sessionId: sid,
        parentSessionId: meta.parent ?? null,
        originHarness: origin,
        title,
        projectHash: hash(this.root),
        branch: state.branch ?? "",
        base: state.base,
        created: events[0]?.at ?? meta.created,
        updated: events.at(-1)?.at ?? meta.created,
        status,
        harnessesUsed: harnessesUsed.length ? harnessesUsed : [origin],
        branches: [],
        lineage: [
          {
            sessionId: sid,
            harness: origin,
            timestamp: meta.created,
            reason: "migrated-from-v1",
          },
        ],
      };
      this.upsertSession(sessionMeta);
      this.indexMessages(sid, msgs);
    }
  }
  upsertSession(s: SessionMetaV2) {
    this.db
      .prepare(
        "INSERT INTO sessions(sid,parent_sid,title,origin_harness,status,created,updated,base,branch,meta) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(sid) DO UPDATE SET title=excluded.title, status=excluded.status, updated=excluded.updated, base=excluded.base, branch=excluded.branch, meta=excluded.meta",
      )
      .run(
        s.sessionId,
        s.parentSessionId,
        s.title,
        s.originHarness,
        s.status,
        s.created,
        s.updated,
        s.base,
        s.branch,
        JSON.stringify(s),
      );
  }
  indexMessages(
    sid: string,
    messages: MessageV2[],
    toolCalls: ToolCallRecordV2[] = [],
    toolResults: ToolResultRecordV2[] = [],
    terminalEntries: TerminalRecordV2[] = [],
  ) {
    const insMsg = this.db.prepare(
      "INSERT OR IGNORE INTO messages(sid,seq,message_id,parent_message_id,role,kind,source_harness,timestamp,content_hash,body) VALUES (?,?,?,?,?,?,?,?,?,?)",
    );
    const insFts = this.db.prepare(
      "INSERT INTO messages_fts(sid,message_id,seq,role,kind,text) VALUES (?,?,?,?,?,?)",
    );
    const hasHash = this.db.prepare(
      "SELECT 1 FROM messages WHERE sid=? AND content_hash=? LIMIT 1",
    );
    const hasSeq = this.db.prepare(
      "SELECT 1 FROM messages WHERE sid=? AND seq=? LIMIT 1",
    );
    let maxSeq = Number(
      (
        this.db
          .prepare("SELECT COALESCE(MAX(seq),0) AS m FROM messages WHERE sid=?")
          .get(sid) as { m: number }
      ).m,
    );
    let added = 0;
    for (const m of messages) {
      if (hasHash.get(sid, m.contentHash)) continue;
      let seq = m.sequence;
      if (hasSeq.get(sid, seq)) seq = ++maxSeq;
      else if (seq > maxSeq) maxSeq = seq;
      const stored: MessageV2 = { ...m, sequence: seq, sessionId: sid };
      const r = insMsg.run(
        sid,
        seq,
        stored.messageId,
        stored.parentMessageId,
        stored.role,
        stored.kind,
        stored.sourceHarness,
        stored.timestamp,
        stored.contentHash,
        JSON.stringify(stored),
      );
      if (r.changes) {
        insFts.run(
          sid,
          stored.messageId,
          seq,
          stored.role,
          stored.kind,
          messageText(stored),
        );
        added++;
      }
    }
    const insTc = this.db.prepare(
      "INSERT OR REPLACE INTO tool_calls(sid,tool_call_id,message_id,name,status,exit_code,body) VALUES (?,?,?,?,?,?,?)",
    );
    for (const tc of toolCalls)
      insTc.run(
        sid,
        tc.toolCallId,
        tc.messageId ?? "",
        tc.name,
        tc.status,
        tc.exitCode ?? null,
        JSON.stringify(tc),
      );
    const insTr = this.db.prepare(
      "INSERT OR REPLACE INTO tool_results(sid,seq,tool_call_id,message_id,is_error,exit_code,body) VALUES (?,?,?,?,?,?,?)",
    );
    let trSeq = Number(
      (
        this.db
          .prepare(
            "SELECT COALESCE(MAX(seq),0) AS m FROM tool_results WHERE sid=?",
          )
          .get(sid) as { m: number }
      ).m,
    );
    for (const tr of toolResults)
      insTr.run(
        sid,
        ++trSeq,
        tr.toolCallId,
        tr.messageId ?? "",
        Number(tr.isError),
        tr.exitCode ?? null,
        JSON.stringify(tr),
      );
    const insTerm = this.db.prepare(
      "INSERT OR REPLACE INTO terminal_history(sid,seq,message_id,command,exit_code,output,timestamp) VALUES (?,?,?,?,?,?,?)",
    );
    let termSeq = Number(
      (
        this.db
          .prepare(
            "SELECT COALESCE(MAX(seq),0) AS m FROM terminal_history WHERE sid=?",
          )
          .get(sid) as { m: number }
      ).m,
    );
    for (const t of terminalEntries)
      insTerm.run(
        sid,
        ++termSeq,
        t.messageId ?? "",
        t.command,
        t.exitCode,
        t.output,
        t.timestamp,
      );
    return added;
  }
  saveV2Session(params: {
    sid?: string;
    parentSessionId?: string | null;
    originHarness: ExtendedHarness;
    title: string;
    messages: MessageV2[];
    toolCalls?: ToolCallRecordV2[];
    toolResults?: ToolResultRecordV2[];
    terminalHistory?: TerminalRecordV2[];
    status?: "active" | "interrupted" | "completed";
    include?: string[];
    binary?: boolean;
    reason?: string;
    filesExtra?: Record<string, Buffer>;
    checkpointOnly?: boolean;
  }) {
    return this.transaction(() => {
      const sid = params.sid ?? randomUUID();
      const existing = this.getSession(sid);
      const snap = snapshot(this.root, params.include ?? [], !!params.binary);
      const ts = now();
      const harnessesUsed = [
        ...new Set([
          ...(existing?.harnessesUsed ?? []),
          params.originHarness,
          ...params.messages.map((m) => m.sourceHarness),
        ]),
      ];
      const lineage = [
        ...(existing?.lineage ?? []),
        ...(params.reason
          ? [
              {
                sessionId: sid,
                harness: params.originHarness,
                timestamp: ts,
                reason: params.reason,
              },
            ]
          : existing
            ? []
            : [
                {
                  sessionId: sid,
                  harness: params.originHarness,
                  timestamp: ts,
                  reason: "created",
                },
              ]),
      ];
      const meta: SessionMetaV2 = {
        schemaVersion: "2.0",
        sessionId: sid,
        parentSessionId:
          params.parentSessionId !== undefined
            ? params.parentSessionId
            : (existing?.parentSessionId ?? null),
        originHarness: existing?.originHarness ?? params.originHarness,
        title:
          params.title.slice(0, 240) ||
          existing?.title ||
          "Session " + sid.slice(0, 8),
        projectHash: hash(this.root),
        branch: snap.state.branch,
        base: snap.state.base,
        created: existing?.created ?? params.messages[0]?.timestamp ?? ts,
        updated: params.messages.at(-1)?.timestamp ?? ts,
        status: params.status ?? existing?.status ?? "interrupted",
        harnessesUsed,
        branches: existing?.branches ?? [],
        lineage,
      };
      this.upsertSession(meta);
      const added = this.indexMessages(
        sid,
        params.messages,
        params.toolCalls ?? [],
        params.toolResults ?? [],
        params.terminalHistory ?? [],
      );
      // Mirror into v1 checkpoints for seamless v1 CLI / bundle compatibility.
      const allMsgs = this.getMessages(sid, { limit: 10000 });
      const events: Event[] = allMsgs.slice(-10000).map((m) => ({
        kind: m.kind,
        text: messageText(m).slice(0, 32768) || "[empty]",
        at: m.timestamp,
        source: ([
          "codex",
          "claude",
          "antigravity",
          "copilot",
          "opencode",
          "manual",
        ].includes(m.sourceHarness)
          ? m.sourceHarness
          : "manual") as Event["source"],
        ...(m.sourceSessionId
          ? { session: m.sourceSessionId.slice(0, 160) }
          : {}),
        ...(m.model ? { model: m.model.slice(0, 160) } : {}),
      }));
      const prevRow = this.db
        .prepare(
          "SELECT id FROM points WHERE sid=? ORDER BY rowid DESC LIMIT 1",
        )
        .get(sid) as { id: string } | undefined;
      const r = seal({
        ...snap,
        events,
        meta: {
          format: "harnessbaton/1",
          requires: "git-binary-patch/1",
          id: randomUUID(),
          session: sid,
          parent: prevRow?.id ?? null,
          created: ts,
          incomplete: meta.status !== "completed",
          events: events.length,
          checksums: {},
        },
      });
      // Save blobs and point without re-inserting duplicate logs (reset logs for sid cleanly).
      pack(r);
      const refs: Record<string, string> = {};
      for (const [k, b] of Object.entries(r.files)) {
        const h = hash(b);
        refs[k] = h;
        this.db
          .prepare(
            "INSERT OR IGNORE INTO blobs VALUES (?,coalesce(?,zeroblob(0)))",
          )
          .run(h, b);
      }
      this.db.prepare("DELETE FROM logs WHERE sid=?").run(sid);
      const addLog = this.db.prepare("INSERT INTO logs VALUES (?,?,?)");
      r.events.forEach((e, i) => addLog.run(sid, i, JSON.stringify(e)));
      this.db
        .prepare("INSERT INTO points VALUES (?,?,?,?,?,?)")
        .run(
          r.meta.id,
          sid,
          JSON.stringify(r.meta),
          JSON.stringify(r.state),
          JSON.stringify(refs),
          0,
        );
      return {
        sessionId: sid,
        checkpointId: r.meta.id,
        addedMessages: added,
        totalMessages: allMsgs.length,
      };
    });
  }
  listSessions(
    opts: { query?: string; limit?: number } = {},
  ): Array<SessionMetaV2 & { messageCount: number; toolCallCount: number }> {
    const rows = this.db
      .prepare("SELECT * FROM sessions ORDER BY updated DESC")
      .all() as Array<{ sid: string; meta: string }>;
    const countMsg = this.db.prepare(
      "SELECT COUNT(*) AS c FROM messages WHERE sid=?",
    );
    const countTc = this.db.prepare(
      "SELECT COUNT(*) AS c FROM tool_calls WHERE sid=?",
    );
    const q = opts.query?.toLowerCase();
    const out = rows
      .map((r) => {
        const meta = JSON.parse(r.meta) as SessionMetaV2;
        return {
          ...meta,
          messageCount: Number((countMsg.get(r.sid) as { c: number }).c),
          toolCallCount: Number((countTc.get(r.sid) as { c: number }).c),
        };
      })
      .filter(
        (s) =>
          !q ||
          s.title.toLowerCase().includes(q) ||
          s.sessionId.toLowerCase().includes(q) ||
          s.originHarness.toLowerCase().includes(q) ||
          s.branch.toLowerCase().includes(q),
      );
    return opts.limit ? out.slice(0, opts.limit) : out;
  }
  getSession(sid?: string): SessionMetaV2 | undefined {
    const row = sid
      ? (this.db.prepare("SELECT meta FROM sessions WHERE sid=?").get(sid) as
          { meta: string } | undefined)
      : (this.db
          .prepare("SELECT meta FROM sessions ORDER BY updated DESC LIMIT 1")
          .get() as { meta: string } | undefined);
    return row ? (JSON.parse(row.meta) as SessionMetaV2) : undefined;
  }
  resolveSessionId(idOrSid?: string): string {
    if (!idOrSid) {
      const s = this.getSession();
      ensure(s, "No saved sessions");
      return s.sessionId;
    }
    if (this.db.prepare("SELECT 1 FROM sessions WHERE sid=?").get(idOrSid))
      return idOrSid;
    const pt = this.db
      .prepare("SELECT sid FROM points WHERE id=?")
      .get(idOrSid) as { sid: string } | undefined;
    if (pt) return pt.sid;
    const prefix = this.db
      .prepare("SELECT sid FROM sessions WHERE sid LIKE ? LIMIT 2")
      .all(idOrSid + "%") as Array<{ sid: string }>;
    ensure(
      prefix.length === 1,
      prefix.length > 1
        ? "Ambiguous session ID prefix"
        : "No matching session or checkpoint",
    );
    return prefix[0].sid;
  }
  getMessages(
    sid: string,
    opts: {
      offset?: number;
      limit?: number;
      role?: string;
      kind?: string;
    } = {},
  ): MessageV2[] {
    const clauses = ["sid=?"];
    const args: Array<string | number> = [sid];
    if (opts.role) {
      clauses.push("role=?");
      args.push(opts.role);
    }
    if (opts.kind) {
      clauses.push("kind=?");
      args.push(opts.kind);
    }
    const limit = Math.min(Math.max(opts.limit ?? 1000, 1), 10000);
    const offset = Math.max(opts.offset ?? 0, 0);
    const rows = this.db
      .prepare(
        `SELECT body FROM messages WHERE ${clauses.join(" AND ")} ORDER BY seq ASC LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset) as Array<{ body: string }>;
    return rows.map((r) => JSON.parse(r.body) as MessageV2);
  }
  getRecentMessages(sid: string, limit = 20): MessageV2[] {
    const n = Math.min(Math.max(limit, 1), 1000);
    const rows = this.db
      .prepare(
        "SELECT body FROM messages WHERE sid=? ORDER BY seq DESC LIMIT ?",
      )
      .all(sid, n) as Array<{ body: string }>;
    return rows.reverse().map((r) => JSON.parse(r.body) as MessageV2);
  }
  getMessageById(sid: string, messageId: string): MessageV2 | undefined {
    const row = this.db
      .prepare("SELECT body FROM messages WHERE sid=? AND message_id=?")
      .get(sid, messageId) as { body: string } | undefined;
    return row ? (JSON.parse(row.body) as MessageV2) : undefined;
  }
  searchMessages(sid: string, query: string, limit = 20): MessageV2[] {
    const fts = safeFtsQuery(query);
    if (!fts) return [];
    const n = Math.min(Math.max(limit, 1), 200);
    const hits = this.db
      .prepare(
        "SELECT m.body FROM messages_fts f JOIN messages m ON m.sid=f.sid AND m.message_id=f.message_id WHERE f.sid=? AND messages_fts MATCH ? ORDER BY bm25(messages_fts) LIMIT ?",
      )
      .all(sid, fts, n) as Array<{ body: string }>;
    return hits.map((r) => JSON.parse(r.body) as MessageV2);
  }
  getToolHistory(sid: string, limit = 100) {
    const n = Math.min(Math.max(limit, 1), 1000);
    const calls = (
      this.db
        .prepare(
          "SELECT body FROM tool_calls WHERE sid=? ORDER BY rowid DESC LIMIT ?",
        )
        .all(sid, n) as Array<{ body: string }>
    )
      .reverse()
      .map((r) => JSON.parse(r.body) as ToolCallRecordV2);
    const results = (
      this.db
        .prepare(
          "SELECT body FROM tool_results WHERE sid=? ORDER BY seq DESC LIMIT ?",
        )
        .all(sid, n) as Array<{ body: string }>
    )
      .reverse()
      .map((r) => JSON.parse(r.body) as ToolResultRecordV2);
    return { calls, results };
  }
  getTerminalHistory(sid: string, limit = 100): TerminalRecordV2[] {
    const n = Math.min(Math.max(limit, 1), 1000);
    return (
      this.db
        .prepare(
          "SELECT seq,message_id,command,exit_code,output,timestamp FROM terminal_history WHERE sid=? ORDER BY seq DESC LIMIT ?",
        )
        .all(sid, n) as Array<any>
    )
      .reverse()
      .map((r) => ({
        id: "term_" + r.seq,
        messageId: r.message_id || undefined,
        command: String(r.command),
        exitCode: r.exit_code === null ? null : Number(r.exit_code),
        output: String(r.output),
        timestamp: String(r.timestamp),
      }));
  }
  getFileHistory(sid: string, file?: string) {
    const rows = this.db
      .prepare(
        "SELECT id, meta, state FROM points WHERE sid=? ORDER BY rowid ASC",
      )
      .all(sid) as Array<{ id: string; meta: string; state: string }>;
    const f = file?.toLowerCase();
    const history: Array<{
      checkpointId: string;
      created: string;
      staged: string[];
      unstaged: string[];
      untracked: string[];
    }> = [];
    for (const r of rows) {
      const m = JSON.parse(r.meta);
      const s = JSON.parse(r.state);
      const match = (list: string[]) =>
        f ? list.filter((p) => p.toLowerCase().includes(f)) : list;
      const staged = match(s.staged ?? []),
        unstaged = match(s.unstaged ?? []),
        untracked = match(s.untracked ?? []);
      if (staged.length || unstaged.length || untracked.length)
        history.push({
          checkpointId: r.id,
          created: m.created,
          staged,
          unstaged,
          untracked,
        });
    }
    return history;
  }
  getLineage(sid: string) {
    const chain: SessionMetaV2[] = [];
    const seen = new Set<string>();
    let cur: string | null = sid;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const s = this.getSession(cur);
      if (!s) break;
      chain.unshift(s);
      cur = s.parentSessionId;
    }
    const children = this.db
      .prepare("SELECT meta FROM sessions WHERE parent_sid=?")
      .all(sid) as Array<{ meta: string }>;
    return {
      ancestors: chain,
      children: children.map((c) => JSON.parse(c.meta) as SessionMetaV2),
    };
  }
  saveMigrationReport(report: MigrationReport) {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO migration_reports(id,sid,from_harness,to_harness,strategy,created,body) VALUES (?,?,?,?,?,?,?)",
      )
      .run(
        report.id,
        report.sessionId,
        report.sourceHarness,
        report.destinationHarness,
        report.strategy,
        report.created,
        JSON.stringify(report),
      );
  }
  listMigrationReports(sid?: string): MigrationReport[] {
    const rows = (
      sid
        ? this.db
            .prepare(
              "SELECT body FROM migration_reports WHERE sid=? ORDER BY created DESC LIMIT 50",
            )
            .all(sid)
        : this.db
            .prepare(
              "SELECT body FROM migration_reports ORDER BY created DESC LIMIT 50",
            )
            .all()
    ) as Array<{ body: string }>;
    return rows.map((r) => JSON.parse(r.body) as MigrationReport);
  }
  acquireLock(sid: string, holder: string, ttlMs = 120000) {
    return this.transaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM session_locks WHERE sid=?")
        .get(sid) as
        { holder: string; pid: number; expires_at: number } | undefined;
      const nowMs = Date.now();
      if (
        existing &&
        existing.holder !== holder &&
        existing.expires_at > nowMs &&
        pidAlive(existing.pid)
      )
        throw Error(
          `Session ${sid} is locked by active process ${existing.pid} (${existing.holder})`,
        );
      this.db
        .prepare(
          "INSERT OR REPLACE INTO session_locks(sid,holder,pid,acquired_at,expires_at) VALUES (?,?,?,?,?)",
        )
        .run(sid, holder, process.pid, now(), nowMs + ttlMs);
    });
  }
  releaseLock(sid: string, holder: string) {
    this.db
      .prepare("DELETE FROM session_locks WHERE sid=? AND holder=?")
      .run(sid, holder);
  }
  list() {
    return this.db
      .prepare("SELECT id,sid,meta,imported FROM points ORDER BY rowid DESC")
      .all()
      .map((x) => ({
        ...JSON.parse(String(x.meta)),
        local: x.sid,
        imported: Boolean(x.imported),
        checksums: undefined,
      }));
  }
  get(id?: string): RecordSet {
    const row = id
      ? this.db.prepare("SELECT * FROM points WHERE id=?").get(id)
      : this.db
          .prepare("SELECT * FROM points ORDER BY rowid DESC LIMIT 1")
          .get();
    ensure(row, "No matching checkpoint");
    const meta = JSON.parse(String(row.meta));
    const events = this.db
      .prepare("SELECT body FROM logs WHERE sid=? ORDER BY seq LIMIT ?")
      .all(row.sid, meta.events)
      .map((e) => JSON.parse(String(e.body)));
    const files = Object.fromEntries(
      Object.entries(JSON.parse(String(row.refs))).map(([k, h]) => {
        const b = Buffer.from(
          (this.db
            .prepare("SELECT data FROM blobs WHERE hash=?")
            .get(String(h))!.data as Uint8Array) ?? new Uint8Array(),
        );
        ensure(hash(b) === h, "Corrupt snapshot");
        return [k, b];
      }),
    );
    const r = { meta, state: JSON.parse(String(row.state)), events, files };
    const original = JSON.stringify(meta.checksums);
    ensure(
      JSON.stringify(seal(r).meta.checksums) === original,
      "Damaged checkpoint",
    );
    return r;
  }
  transaction<T>(work: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
  private insert(r: RecordSet, sid: string, offset: number, imported = false) {
    pack(r);
    const refs: Record<string, string> = {};
    for (const [k, b] of Object.entries(r.files)) {
      const h = hash(b);
      refs[k] = h;
      this.db
        .prepare(
          "INSERT OR IGNORE INTO blobs VALUES (?,coalesce(?,zeroblob(0)))",
        )
        .run(h, b);
    }
    const add = this.db.prepare("INSERT INTO logs VALUES (?,?,?)");
    r.events
      .slice(offset)
      .forEach((e, i) => add.run(sid, offset + i, JSON.stringify(e)));
    this.db
      .prepare("INSERT INTO points VALUES (?,?,?,?,?,?)")
      .run(
        r.meta.id,
        sid,
        JSON.stringify(r.meta),
        JSON.stringify(r.state),
        JSON.stringify(refs),
        Number(imported),
      );
    return r.meta.id;
  }
  import(r: RecordSet) {
    return this.transaction(() => {
      const sid = randomUUID();
      const id = this.insert(r, sid, 0, true);
      const msgs: MessageV2[] = [];
      let prev: string | null = null;
      r.events.forEach((e, idx) => {
        const m = eventToMessageV2(e, sid, idx + 1, prev);
        prev = m.messageId;
        msgs.push(m);
      });
      const origin = (r.events[0]?.source ?? "manual") as ExtendedHarness;
      const title =
        r.events
          .find((e) => e.kind === "prompt")
          ?.text.split(/\r?\n/)[0]
          .slice(0, 120) || "Imported " + sid.slice(0, 8);
      this.upsertSession({
        schemaVersion: "2.0",
        sessionId: sid,
        parentSessionId: r.meta.parent ?? null,
        originHarness: origin,
        title,
        projectHash: hash(this.root),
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
            sessionId: sid,
            harness: origin,
            timestamp: r.meta.created,
            reason: "imported-v1",
          },
        ],
      });
      this.indexMessages(sid, msgs);
      return id;
    });
  }
  save(batch: Event[], include: string[] = [], binary = false, fresh = false) {
    return this.transaction(() => {
      const last = fresh ? undefined : this.list()[0];
      const prior = last ? this.get(last.id) : undefined;
      const events = [...(prior?.events || []), ...batch];
      ensure(events.length <= 10000, "Start a new session with --new");
      const sid = last?.local ?? randomUUID();
      const snap = snapshot(this.root, include, binary);
      const r = seal({
        ...snap,
        events,
        meta: {
          format: "harnessbaton/1",
          requires: "git-binary-patch/1",
          id: randomUUID(),
          session: sid,
          parent: prior?.meta.id ?? null,
          created: now(),
          incomplete: batch.at(-1)?.kind !== "stop",
          events: events.length,
          checksums: {},
        },
      });
      const id = this.insert(r, sid, prior?.events.length ?? 0);
      // Mirror incrementally into v2 session + FTS5 tables.
      const prevCount = prior?.events.length ?? 0;
      const newMsgs: MessageV2[] = [];
      let prevId: string | null = prevCount
        ? (this.getRecentMessages(sid, 1)[0]?.messageId ?? null)
        : null;
      batch.forEach((e, i) => {
        const m = eventToMessageV2(e, sid, prevCount + i + 1, prevId);
        prevId = m.messageId;
        newMsgs.push(m);
      });
      const existingMeta = this.getSession(sid);
      const origin = (existingMeta?.originHarness ??
        events[0]?.source ??
        "manual") as ExtendedHarness;
      const title =
        existingMeta?.title ||
        events
          .find((e) => e.kind === "prompt")
          ?.text.split(/\r?\n/)[0]
          .slice(0, 120) ||
        "Session " + sid.slice(0, 8);
      const used = [
        ...new Set([
          ...(existingMeta?.harnessesUsed ?? []),
          ...events.map((e) => e.source as ExtendedHarness),
        ]),
      ];
      this.upsertSession({
        schemaVersion: "2.0",
        sessionId: sid,
        parentSessionId: existingMeta?.parentSessionId ?? null,
        originHarness: origin,
        title,
        projectHash: hash(this.root),
        branch: snap.state.branch,
        base: snap.state.base,
        created: existingMeta?.created ?? r.meta.created,
        updated: r.meta.created,
        status: r.meta.incomplete ? "interrupted" : "completed",
        harnessesUsed: used.length ? used : [origin],
        branches: existingMeta?.branches ?? [],
        lineage: existingMeta?.lineage ?? [
          {
            sessionId: sid,
            harness: origin,
            timestamp: r.meta.created,
            reason: "created",
          },
        ],
      });
      this.indexMessages(sid, newMsgs);
      return id;
    });
  }
  delete(sid: string) {
    return this.transaction(() => {
      const n = this.db
        .prepare("DELETE FROM points WHERE sid=?")
        .run(sid).changes;
      ensure(n, "Unknown local session");
      this.db.prepare("DELETE FROM logs WHERE sid=?").run(sid);
      this.db.prepare("DELETE FROM messages_fts WHERE sid=?").run(sid);
      this.db.prepare("DELETE FROM messages WHERE sid=?").run(sid);
      this.db.prepare("DELETE FROM tool_calls WHERE sid=?").run(sid);
      this.db.prepare("DELETE FROM tool_results WHERE sid=?").run(sid);
      this.db.prepare("DELETE FROM terminal_history WHERE sid=?").run(sid);
      this.db.prepare("DELETE FROM migration_reports WHERE sid=?").run(sid);
      this.db.prepare("DELETE FROM session_locks WHERE sid=?").run(sid);
      this.db.prepare("DELETE FROM sessions WHERE sid=?").run(sid);
      this.db.exec(
        "DELETE FROM blobs WHERE hash NOT IN (SELECT value FROM points,json_each(points.refs))",
      );
      return n;
    });
  }
}
