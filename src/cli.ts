#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline";
import { createInterface as prompt } from "node:readline/promises";
import {
  readFileSync,
  writeFileSync,
  statSync,
  lstatSync,
  createReadStream,
} from "node:fs";
import { resolve } from "node:path";
import { Store } from "./store.js";
import {
  launchSpec,
  adapters,
  detect,
  checkEnvironment,
  hook,
  target,
  parse,
  checkOrigin,
} from "./adapters.js";
import { rootOf, status, recover } from "./git.js";
import {
  ensure,
  extendedHarness,
  harness,
  type Event,
  type ExtendedHarness,
} from "./model.js";
import { limit, pack, unpack, project, renderHandoff } from "./bundle.js";
import {
  createBundleV2FromStore,
  packV2,
  unpackAny,
  upgradeV1ToV2,
} from "./bundle-v2.js";
import {
  discoverSessions,
  loadDiscoveredSession,
  parseCopilotCliEvents,
  parseCursorSession,
  parseGeminiSession,
} from "./discover.js";
import { buildContextIndex } from "./context.js";
import { runMigration } from "./migrate.js";
import {
  compatibilityMatrix,
  harnessRegistry,
  PRIMARY_HARNESSES,
} from "./registry.js";

const str = { type: "string" } as const,
  flag = { type: "boolean" } as const;
const log = (v: unknown) =>
  console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
const write = (path: string, b: Buffer | string, replace = false) => {
  if (replace) {
    const st = lstatSync(path, { throwIfNoEntry: false });
    ensure(!st || st.isFile(), "Refusing to replace symlink or non-file");
    writeFileSync(path, b, { flag: "w", mode: 0o600 });
    return;
  }
  writeFileSync(path, b, { flag: "wx", mode: 0o600 });
};
const help =
  "agent-session doctor | init [--hooks codex,claude [--merge] --yes] | uninstall --yes | list | status | show [--id UUID] [--max-events N] | diff [--id UUID] | discover [--from NAME] [--project path] [--query text] [--interactive] | history [--project path] [--query text] | inspect SESSION_ID | compatibility [--from NAME] [--to NAME] | track [--from NAME | --auto] [--input file] [--batch] | checkpoint [--new] [--task text] [--include path] [--binary] | capture --from NAME [--input file] [--batch] | switch --to NAME [--full] [--budget N] [--max-events N] [--output HANDOFF.md --yes [--replace] | --launch [--id UUID] --yes [--replace]] [--wizard] | migrate [--from NAME] --to NAME [--session ID | --latest] [--budget N] [--dry-run] [--launch] [--replace] [--yes] | resume [--latest | --session ID] [--to NAME] [--launch] [--yes] | sync [--from NAME] [--session ID] | export [--full] [--encrypt] [--passphrase-env VAR] --output session.zip | import [session.zip | --from NAME --session ID] [--passphrase-env VAR] | restore [--full] [--worktree path] [--dry-run | --apply --yes] | delete LOCAL_ID --yes | mcp [--allow-save] [--allow-export path] [--allow-discover]";

async function ask(question: string) {
  const rl = prompt({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function readPassphrase(envVar?: string): string | undefined {
  if (!envVar) return undefined;
  ensure(/^[A-Z_][A-Z0-9_]*$/i.test(envVar), "Invalid passphrase env var name");
  const val = process.env[envVar];
  ensure(val && val.length >= 1, `Environment variable ${envVar} is empty`);
  return val;
}

function formatTable(
  rows: Array<{
    sessionId: string;
    title: string;
    harness: string;
    project: string;
    messages: number;
    lastActivity: string;
    status: string;
    compatibility: string;
  }>,
) {
  if (!rows.length) return "No matching sessions found.";
  return JSON.stringify(rows, null, 2);
}

async function main() {
  const {
    positionals: [cmd, arg],
    values: v,
  } = parseArgs({
    allowPositionals: true,
    options: {
      help: flag,
      yes: flag,
      new: flag,
      binary: flag,
      batch: flag,
      merge: flag,
      replace: flag,
      launch: flag,
      apply: flag,
      "dry-run": flag,
      full: flag,
      auto: flag,
      latest: flag,
      interactive: flag,
      wizard: flag,
      encrypt: flag,
      "allow-save": flag,
      "allow-discover": flag,
      "allow-export": str,
      "passphrase-env": str,
      worktree: str,
      hooks: str,
      from: str,
      to: str,
      session: str,
      project: str,
      query: str,
      budget: str,
      input: str,
      output: str,
      id: str,
      "max-events": str,
      event: str,
      include: { type: "string", multiple: true },
      note: str,
      decision: str,
      task: str,
      done: str,
      test: str,
      plan: str,
      prompt: str,
      reply: str,
      error: str,
    },
  });
  if (!cmd || v.help) {
    log(help);
    return;
  }
  const doctor = () => Object.keys(adapters).map((k) => detect(target(k)));
  if (cmd === "doctor") {
    let proj;
    try {
      proj = rootOf();
    } catch {}
    log({
      node: process.version,
      ...checkEnvironment(),
      project: proj,
      harnesses: doctor(),
    });
    return;
  }
  if (cmd === "compatibility") {
    const fromF = v.from ? extendedHarness.parse(v.from) : undefined;
    const toF = v.to ? extendedHarness.parse(v.to) : undefined;
    log({
      matrix: compatibilityMatrix(fromF, toF),
      plannedHarnesses: Object.values(harnessRegistry)
        .filter((h) => h.status === "planned")
        .map((h) => ({ id: h.id, name: h.name, notes: h.discovery.notes })),
    });
    return;
  }
  if (cmd === "discover") {
    const fromF = v.from ? extendedHarness.parse(v.from) : undefined;
    const proj = v.project ? resolve(v.project) : undefined;
    const rows = discoverSessions({
      from: fromF,
      project: proj,
      query: v.query,
    });
    if (v.interactive && process.stdin.isTTY && rows.length) {
      rows.forEach((r, idx) =>
        log(
          `${idx + 1}. [${r.harness}] ${r.sessionId} | ${r.title} | ${r.messageCount} msgs | ${r.status} | ${r.lastActivity}`,
        ),
      );
      const ans = await ask(
        "Enter number to print import command (or press Enter to exit): ",
      );
      const idx = Number(ans) - 1;
      if (Number.isInteger(idx) && rows[idx]) {
        const chosen = rows[idx];
        log(
          `agent-session import --from ${chosen.harness} --session ${chosen.sessionId}`,
        );
      }
      return;
    }
    log(
      formatTable(
        rows.map((r) => ({
          sessionId: r.sessionId,
          title: r.title,
          harness: r.harness,
          project: r.project,
          messages: r.messageCount,
          lastActivity: r.lastActivity,
          status: r.status,
          compatibility: r.compatibility,
        })),
      ),
    );
    return;
  }

  const root = rootOf();
  if (cmd === "init") {
    const info = doctor();
    log({ root, harnesses: info });
    const store = new Store(root, true);
    let names = v.hooks;
    if (!names && process.stdin.isTTY && !v.yes) {
      names = await ask(
        "Install local capture hooks for codex, claude, copilot, antigravity, cursor, gemini or copilot-cli? Enter comma-separated names to consent, or press Enter for none. ",
      );
    } else if (names) ensure(v.yes, "Hook installation requires --yes");
    if (names)
      for (const name of names.split(",")) {
        const t = target(name.trim());
        if (hook(root, t, false, !!v.merge))
          store.db.prepare("INSERT OR IGNORE INTO managed VALUES (?)").run(t);
      }
    log(
      "Project enrolled. Hooks require agent-session on PATH and harness trust.",
    );
    return;
  }

  const store = new Store(root);
  const get = () => store.get(v.id);

  const importDiscovered = (
    fromName: ExtendedHarness,
    sessionId: string,
    include?: string[],
    binary = false,
  ) => {
    const loaded = loadDiscoveredSession(fromName, sessionId, root);
    const saved = store.saveV2Session({
      originHarness: loaded.harness,
      title: loaded.title,
      messages: loaded.messages,
      toolCalls: loaded.toolCalls,
      toolResults: loaded.toolResults,
      terminalHistory: loaded.terminalHistory,
      status: loaded.status,
      include,
      binary,
      reason: `imported-from-${loaded.harness}`,
    });
    return {
      ...saved,
      sourceHarness: loaded.harness,
      sourceSessionId: loaded.sessionId,
      discoveredMessages: loaded.discoveredCount,
      redactedCount: loaded.redactedCount,
      omittedCount: loaded.omittedCount,
    };
  };

  switch (cmd) {
    case "uninstall": {
      ensure(v.yes, "Requires --yes");
      const skipped: string[] = [];
      for (const row of store.db.prepare("SELECT target FROM managed").all()) {
        const t = target(String(row.target));
        try {
          hook(root, t, true);
          store.db.prepare("DELETE FROM managed WHERE target=?").run(t);
        } catch {
          skipped.push(adapters[t].config);
        }
      }
      log({ leftUntouched: skipped });
      break;
    }
    case "list":
      log(store.list());
      break;
    case "history": {
      const proj = v.project ? resolve(v.project) : root;
      const local = store.listSessions({ query: v.query }).map((s) => ({
        sessionId: s.sessionId,
        title: s.title,
        harness: s.harnessesUsed.join(","),
        project: proj,
        messages: s.messageCount,
        lastActivity: s.updated,
        status: s.status,
        compatibility: "Stored in HarnessBaton v2 (FTS5 + MCP ready)",
      }));
      log(formatTable(local));
      break;
    }
    case "inspect": {
      const targetId = arg ?? v.session ?? v.id;
      ensure(targetId, "Specify a session or checkpoint ID");
      const sid = store.resolveSessionId(targetId);
      const session = store.getSession(sid)!;
      const msgs = store.getMessages(sid, { limit: 10000 });
      const { index } = buildContextIndex({ messages: msgs });
      const tools = store.getToolHistory(sid, 50);
      const lineage = store.getLineage(sid);
      const reports = store.listMigrationReports(sid);
      log({
        session,
        stats: {
          messages: index.totalMessages,
          tokens: index.totalTokens,
          pendingTasks: index.pendingTasks.length,
          decisions: index.decisions.length,
          failedAttempts: index.failedAttempts.length,
          toolCalls: tools.calls.length,
          chunks: index.chunks.length,
        },
        lineage: {
          ancestors: lineage.ancestors.map((a) => ({
            sessionId: a.sessionId,
            originHarness: a.originHarness,
            title: a.title,
          })),
          children: lineage.children.map((c) => c.sessionId),
        },
        recentMessages: msgs.slice(-10),
        migrations: reports.slice(0, 5),
      });
      break;
    }
    case "status":
      log({ ...status(root), latest: store.list()[0] });
      break;
    case "show": {
      const r = get();
      const maxEvents = v["max-events"] ? Number(v["max-events"]) : 20;
      ensure(
        Number.isInteger(maxEvents) && maxEvents >= 1 && maxEvents <= 1000,
        "Expected --max-events between 1 and 1000",
      );
      const { pending, tests } = project(r);
      log({
        meta: { ...r.meta, checksums: undefined },
        state: r.state,
        pending,
        tests,
        events: r.events
          .map((e, i) => ({ ref: i + 1, ...e }))
          .slice(-maxEvents),
        patchBytes: {
          staged: r.files["staged.patch"]?.length ?? 0,
          unstaged: r.files["unstaged.patch"]?.length ?? 0,
        },
      });
      break;
    }
    case "diff": {
      const r = get();
      const formatPatch = (b: Buffer | undefined) => {
        if (!b || !b.length) return "";
        const text = b.toString("utf8");
        return text.includes("GIT binary patch")
          ? `[binary patch omitted: ${b.length} bytes]`
          : text;
      };
      log({
        id: r.meta.id,
        base: r.state.base,
        branch: r.state.branch,
        staged: r.state.staged,
        unstaged: r.state.unstaged,
        untracked: r.state.untracked,
        patches: {
          staged: formatPatch(r.files["staged.patch"]),
          unstaged: formatPatch(r.files["unstaged.patch"]),
        },
      });
      break;
    }
    case "checkpoint": {
      const batch: Event[] = [];
      for (const kind of [
        "prompt",
        "reply",
        "plan",
        "decision",
        "task",
        "done",
        "test",
        "error",
        "note",
      ] as const)
        if (v[kind]) batch.push(...parse({ kind, text: v[kind] }, "manual"));
      log(store.save(batch, v.include, v.binary, v.new));
      break;
    }
    case "hook": {
      const r = JSON.parse(readFileSync(0, "utf8"));
      checkOrigin(root, r);
      const source = target(v.from || "");
      const batch = parse({ ...r, hook_event_name: v.event }, source);
      if (batch.length) store.save(batch);
      log("{}");
      break;
    }
    case "track": {
      if (v.auto) {
        const discovered = discoverSessions({ project: root, limit: 10 });
        ensure(
          discovered.length > 0,
          "No discoverable sessions for this project. Use `agent-session init --hooks ...` or `capture`.",
        );
        const latest = discovered[0];
        const res = importDiscovered(
          latest.harness,
          latest.sessionId,
          v.include,
          !!v.binary,
        );
        log({ autoTracked: true, ...res });
        break;
      }
      ensure(v.from, "Specify --from NAME or --auto");
      const fromName = extendedHarness.parse(v.from);
      if (v.input) {
        if (
          fromName === "cursor" ||
          fromName === "gemini" ||
          fromName === "copilot-cli"
        ) {
          const loaded =
            fromName === "cursor"
              ? parseCursorSession(v.input, root)
              : fromName === "gemini"
                ? parseGeminiSession(v.input)
                : parseCopilotCliEvents(v.input);
          ensure(loaded, "No supported public events in " + v.input);
          log(
            store.saveV2Session({
              originHarness: fromName,
              title: loaded.title,
              messages: loaded.messages,
              toolCalls: loaded.toolCalls,
              toolResults: loaded.toolResults,
              terminalHistory: loaded.terminalHistory,
              status: loaded.status,
              include: v.include,
              binary: v.binary,
              reason: `tracked-from-${fromName}`,
            }),
          );
          break;
        }
        const s = readFileSync(v.input, "utf8");
        const lines = s.split(/\r?\n/).filter(Boolean);
        let saved = 0;
        const src = harness.parse(fromName);
        const cmds = new Map<string, string>();
        for (const l of lines) {
          let r;
          try {
            r = JSON.parse(l);
          } catch {
            continue;
          }
          const ev = parse(r, src, undefined, cmds);
          if (ev.length) {
            store.save(ev, v.include, v.binary);
            saved += ev.length;
          }
        }
        log({ tracked: saved, from: fromName });
      } else {
        const list = discoverSessions({
          from: fromName,
          project: root,
          limit: 1,
        });
        ensure(
          list.length > 0,
          `No ${fromName} session found for this project`,
        );
        log(
          importDiscovered(fromName, list[0].sessionId, v.include, !!v.binary),
        );
      }
      break;
    }
    case "sync": {
      const fromName = v.from ? extendedHarness.parse(v.from) : undefined;
      let targetSid = v.session;
      let srcHarness = fromName;
      if (!targetSid) {
        const latestDiscovered = discoverSessions({
          from: fromName,
          project: root,
          limit: 1,
        })[0];
        ensure(
          latestDiscovered,
          "No source session found to sync for this project.",
        );
        targetSid = latestDiscovered.sessionId;
        srcHarness = latestDiscovered.harness;
      }
      ensure(srcHarness, "Specify --from when passing --session");
      const localLatest = store.getSession();
      const loaded = loadDiscoveredSession(srcHarness, targetSid, root);
      const res = store.saveV2Session({
        sid: localLatest?.sessionId,
        originHarness: loaded.harness,
        title: localLatest?.title ?? loaded.title,
        messages: loaded.messages,
        toolCalls: loaded.toolCalls,
        toolResults: loaded.toolResults,
        terminalHistory: loaded.terminalHistory,
        status: loaded.status,
        include: v.include,
        binary: v.binary,
        reason: `synced-from-${loaded.harness}`,
      });
      log({ synced: true, ...res });
      break;
    }
    case "capture": {
      const extSource = extendedHarness.parse(v.from);
      if (
        v.input &&
        (extSource === "cursor" ||
          extSource === "gemini" ||
          extSource === "copilot-cli")
      ) {
        const loaded =
          extSource === "cursor"
            ? parseCursorSession(v.input, root)
            : extSource === "gemini"
              ? parseGeminiSession(v.input)
              : parseCopilotCliEvents(v.input);
        ensure(
          loaded,
          "No supported public events. Use checkpoint with explicit notes.",
        );
        const saved = store.saveV2Session({
          originHarness: extSource,
          title: v.prompt || loaded.title,
          messages: loaded.messages,
          toolCalls: loaded.toolCalls,
          toolResults: loaded.toolResults,
          terminalHistory: loaded.terminalHistory,
          status: loaded.status,
          include: v.include,
          binary: v.binary,
          reason: `captured-from-${extSource}`,
        });
        log({ count: saved.totalMessages, invalid: 0, ...saved });
        break;
      }
      ensure(
        !["cursor", "gemini", "copilot-cli"].includes(extSource),
        `Use --input <file> or discover/import --from ${extSource}`,
      );
      const source = harness.parse(extSource);
      let session: string | undefined,
        count = 0,
        invalid = 0;
      let lastReply: string | undefined;
      const commands = new Map<string, string>();
      const batched: Event[] = [];
      const flush = (events: Event[]) => {
        if (!events.length) return;
        if (v.batch) {
          ensure(
            batched.length + events.length <= 10000,
            "Too many events in one batch",
          );
          batched.push(...events);
        } else {
          store.save(events, v.include, v.binary, v.new && !count);
        }
        count += events.length;
      };
      if (v.prompt) flush(parse({ kind: "prompt", text: v.prompt }, "manual"));
      function consume(r: any) {
        if (r?.type === "thread.started" && typeof r.thread_id === "string")
          session = r.thread_id;
        const events = parse(r, source, session, commands);
        if (source === "claude") {
          if (
            r?.type === "result" &&
            events[0]?.kind === "reply" &&
            events[0].text === lastReply
          )
            events.shift();
          if (r?.type === "assistant")
            lastReply = events.filter((e) => e.kind === "reply").at(-1)?.text;
          else if (r?.type === "result" || r?.type === "user")
            lastReply = undefined;
        }
        flush(events);
      }
      function line(s: string) {
        if (!s.trim()) return;
        if (s.length > 4 * 1024 * 1024) {
          invalid++;
          return;
        }
        let r;
        try {
          r = JSON.parse(s);
        } catch {
          invalid++;
          return;
        }
        consume(r);
      }
      if (v.input) {
        const st = statSync(v.input);
        ensure(st.isFile(), "Expected a regular file");
        let parsedSingle = false;
        if (st.size <= limit) {
          const s = readFileSync(v.input).toString();
          let r;
          try {
            r = JSON.parse(s);
          } catch {}
          if (r) {
            consume(r);
            parsedSingle = true;
          } else s.split(/\r?\n/).forEach(line);
        }
        if (!parsedSingle && st.size > limit)
          for await (const s of createInterface({
            input: createReadStream(v.input, { encoding: "utf8" }),
          }))
            line(s);
      } else
        for await (const s of createInterface({ input: process.stdin }))
          line(s);
      if (invalid)
        flush(
          parse(
            {
              kind: "error",
              text: "Incomplete or invalid records skipped: " + invalid,
            },
            "manual",
          ),
        );
      if (v.batch && batched.length)
        store.save(batched, v.include, v.binary, !!v.new);
      ensure(
        count || invalid,
        "No supported public events. Use checkpoint with explicit notes.",
      );
      log({ count, invalid, ...(v.batch ? { batched: true } : {}) });
      break;
    }
    case "export": {
      ensure(v.output, "Specify --output");
      const passphrase = readPassphrase(v["passphrase-env"]);
      ensure(
        !v.encrypt || passphrase,
        "Encryption requires --passphrase-env VAR",
      );
      if (v.full || v.encrypt) {
        const sid = v.id
          ? store.resolveSessionId(v.id)
          : store.resolveSessionId();
        const session = store.getSession(sid)!;
        const pt = store.list().find((p) => p.local === sid);
        const snap = pt ? store.get(pt.id) : get();
        const bundle = createBundleV2FromStore({
          sessionId: sid,
          checkpointId: snap.meta.id,
          session,
          messages: store.getMessages(sid, { limit: 100000 }),
          toolCalls: store.getToolHistory(sid, 10000).calls,
          toolResults: store.getToolHistory(sid, 10000).results,
          terminalHistory: store.getTerminalHistory(sid, 10000),
          state: snap.state,
          files: snap.files,
          encrypted: !!passphrase,
        });
        write(v.output, packV2(bundle, passphrase), !!v.replace);
        log({
          exported: true,
          format: "harnessbaton/2",
          encrypted: !!passphrase,
        });
      } else {
        write(v.output, pack(get()), !!v.replace);
        log("Exported");
      }
      break;
    }
    case "import": {
      if (v.from && v.session) {
        const fromName = extendedHarness.parse(v.from);
        log(importDiscovered(fromName, v.session, v.include, !!v.binary));
        break;
      }
      ensure(arg, "Specify archive or --from NAME --session ID");
      const st = statSync(arg);
      ensure(
        st.isFile() && st.size <= 64 * 1024 * 1024,
        "Expected a regular archive file up to 64 MiB",
      );
      const raw = readFileSync(arg);
      const passphrase = readPassphrase(v["passphrase-env"]);
      const unpacked = unpackAny(raw, passphrase);
      if (unpacked.version === 1) {
        log(store.import(unpacked.v1));
      } else {
        const b = unpacked.v2;
        const saved = store.saveV2Session({
          originHarness: b.session.originHarness,
          parentSessionId: b.session.sessionId,
          title: b.session.title,
          messages: b.messages,
          toolCalls: b.toolCalls,
          toolResults: b.toolResults,
          terminalHistory: b.terminalHistory,
          status: b.session.status,
          reason: "imported-v2",
        });
        log({
          ...saved,
          format: "harnessbaton/2",
          encrypted: unpacked.encrypted,
          workspaceBase: b.state.base,
        });
      }
      break;
    }
    case "restore": {
      const r = get();
      log({
        preview: r.state,
        id: r.meta.id,
        destination: v.worktree ?? root,
        ...(v.full ? { mode: "full-v2" } : {}),
      });
      ensure(
        !v.apply || (v.yes && !v["dry-run"]),
        "Apply requires --apply --yes without --dry-run",
      );
      store.transaction(() => recover(root, r, !!v.apply, v.worktree));
      log(
        v.apply
          ? "Restored"
          : "Checks passed. Review files before --apply --yes.",
      );
      break;
    }
    case "migrate":
    case "resume": {
      let toTarget: ReturnType<typeof target>;
      if (cmd === "resume" && !v.to) {
        const sid0 = store.resolveSessionId(v.session ?? v.id);
        const s0 = store.getSession(sid0);
        const orig = s0?.originHarness ?? "claude";
        toTarget = target(PRIMARY_HARNESSES.includes(orig) ? orig : "claude");
      } else {
        toTarget = target(v.to || "");
      }
      let sid: string;
      if (v.session || v.id) {
        if (v.from) {
          const imp = importDiscovered(
            extendedHarness.parse(v.from),
            v.session ?? v.id!,
            v.include,
            !!v.binary,
          );
          sid = imp.sessionId;
        } else {
          sid = store.resolveSessionId(v.session ?? v.id);
        }
      } else if (v.from) {
        const found = discoverSessions({
          from: extendedHarness.parse(v.from),
          project: root,
          limit: 1,
        });
        ensure(found.length > 0, `No ${v.from} session found for this project`);
        sid = importDiscovered(
          found[0].harness,
          found[0].sessionId,
          v.include,
          !!v.binary,
        ).sessionId;
      } else {
        const latestLocal = store.getSession();
        if (latestLocal) sid = latestLocal.sessionId;
        else {
          const found = discoverSessions({ project: root, limit: 1 });
          ensure(found.length > 0, "No local or discoverable sessions found");
          sid = importDiscovered(
            found[0].harness,
            found[0].sessionId,
            v.include,
            !!v.binary,
          ).sessionId;
        }
      }
      const apply = !v["dry-run"] && (!!v.yes || !!v.launch);
      const budget = v.budget ? Number(v.budget) : 32000;
      const result = runMigration({
        store,
        sessionId: sid,
        to: toTarget,
        budgetTokens: budget,
        apply,
        launch: !!v.launch,
        replace: !!v.replace,
        outputDir: v.output,
      });
      log(result.preview);
      break;
    }
    case "switch": {
      if (v.full || v.wizard) {
        let toStr = v.to || "";
        if (!toStr && v.wizard && process.stdin.isTTY) {
          toStr = await ask(
            "Destination harness (codex, claude, antigravity, copilot, opencode, cursor, gemini, copilot-cli): ",
          );
        }
        const t = target(toStr);
        let sid: string;
        if (v.id || v.session) {
          sid = store.resolveSessionId(v.id ?? v.session);
        } else {
          const existing = store.getSession();
          const disc = existing
            ? []
            : discoverSessions({ project: root, limit: 5 });
          if (existing) sid = existing.sessionId;
          else if (disc.length === 1) {
            sid = importDiscovered(
              disc[0].harness,
              disc[0].sessionId,
              v.include,
              !!v.binary,
            ).sessionId;
          } else if (disc.length > 1 && process.stdin.isTTY) {
            disc.forEach((d, i) =>
              log(`${i + 1}. [${d.harness}] ${d.sessionId} — ${d.title}`),
            );
            const pick = Number(await ask("Select session number: ")) - 1;
            ensure(disc[pick], "Invalid session selection");
            sid = importDiscovered(
              disc[pick].harness,
              disc[pick].sessionId,
              v.include,
              !!v.binary,
            ).sessionId;
          } else {
            ensure(
              existing || disc.length > 0,
              "No sessions found. Run checkpoint, capture, or discover first.",
            );
            sid = importDiscovered(
              disc[0].harness,
              disc[0].sessionId,
              v.include,
              !!v.binary,
            ).sessionId;
          }
        }
        const apply = !v["dry-run"] && (!!v.yes || !!v.launch);
        const budget = v.budget ? Number(v.budget) : 32000;
        const res = runMigration({
          store,
          sessionId: sid,
          to: t,
          budgetTokens: budget,
          apply,
          launch: !!v.launch,
          replace: !!v.replace,
          outputDir: v.output,
        });
        log(res.preview);
        break;
      }
      const t = target(v.to || ""),
        r = get(),
        st = status(root);
      const maxEvents = v["max-events"] ? Number(v["max-events"]) : 16;
      const handoff = renderHandoff(r, maxEvents);
      const active = new Set<string>();
      for (const e of r.events)
        if (e.session) {
          if (e.kind === "stop" || e.kind === "error") active.delete(e.session);
          else active.add(e.session);
        }
      log({
        ...detect(t),
        workspace: st,
        possiblyActiveSessions: [...active],
        baseMatches: st.base === r.state.base,
        warning:
          "Pause other agents. External activity cannot be ruled out. Review before sharing.",
      });
      log(handoff);
      if (v.launch) {
        ensure(
          v.id &&
            v.yes &&
            !v.output &&
            !v["dry-run"] &&
            !st.indexLock &&
            st.base === r.state.base,
          "Launch requires --id, --yes, matching base and unlocked workspace without --output or --dry-run",
        );
        const spec = launchSpec(t, root);
        write(resolve(root, "HANDOFF.md"), handoff, !!v.replace);
        const result = spawnSync(spec.command, spec.args, {
          cwd: root,
          stdio: "inherit",
          shell: false,
        });
        ensure(
          result.status === 0,
          "Target exited unsuccessfully. Review HANDOFF.md locally.",
        );
      }
      if (v.output) {
        ensure(v.yes && !st.indexLock, "Requires --yes and unlocked index");
        write(v.output, handoff, !!v.replace);
      }
      break;
    }
    case "delete":
      ensure(arg && v.yes, "Specify local session ID and --yes");
      log(store.delete(arg));
      break;
    case "mcp":
      await (
        await import("./mcp.js")
      ).serve(
        store,
        !!v["allow-save"],
        v["allow-export"] ? resolve(v["allow-export"]) : undefined,
        !!v["allow-discover"],
      );
      break;
    default:
      throw Error(help);
  }
}
main().catch((e) => {
  const message =
    e instanceof Error && e.constructor === Error && !("code" in e)
      ? e.message
      : "Invalid input, inaccessible file, duplicate checkpoint or configuration error";
  console.error("agent-session: " + message);
  process.exitCode = 1;
});
