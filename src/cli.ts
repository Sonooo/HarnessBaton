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
import { ensure, harness, type Event } from "./model.js";
import { limit, pack, unpack, project, renderHandoff } from "./bundle.js";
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
function read(path: string) {
  const s = statSync(path);
  ensure(s.isFile() && s.size <= limit, "Expected a regular file up to 24 MiB");
  return readFileSync(path);
}
const help =
  "agent-session doctor | init [--hooks codex,claude [--merge] --yes] | uninstall --yes | list | status | show [--id UUID] [--max-events N] | diff [--id UUID] | checkpoint [--new] [--task text] [--include path] [--binary] | capture --from NAME [--input file] [--batch] | switch --to NAME [--max-events N] [--output HANDOFF.md --yes [--replace] | --launch --id UUID --yes [--replace]] | export --output session.zip | import session.zip | restore [--worktree path] [--dry-run | --apply --yes] | delete LOCAL_ID --yes | mcp";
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
      "allow-save": flag,
      "allow-export": str,
      worktree: str,
      hooks: str,
      from: str,
      to: str,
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
    let project;
    try {
      project = rootOf();
    } catch {}
    log({
      node: process.version,
      ...checkEnvironment(),
      project,
      harnesses: doctor(),
    });
    return;
  }
  const root = rootOf();
  if (cmd === "init") {
    const info = doctor();
    log({ root, harnesses: info });
    const store = new Store(root, true);
    let names = v.hooks;
    if (!names && process.stdin.isTTY && !v.yes) {
      const rl = prompt({ input: process.stdin, output: process.stdout });
      try {
        names = await rl.question(
          "Install local capture hooks for codex, claude, copilot or antigravity? Enter comma-separated names to consent, or press Enter for none. ",
        );
      } finally {
        rl.close();
      }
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
    case "capture": {
      const source = harness.parse(v.from);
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
    case "export":
      ensure(v.output, "Specify --output");
      write(v.output, pack(get()));
      log("Exported");
      break;
    case "import":
      ensure(arg, "Specify archive");
      log(store.import(unpack(read(arg))));
      break;
    case "restore": {
      const r = get();
      log({ preview: r.state, id: r.meta.id, destination: v.worktree ?? root });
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
    case "switch": {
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
