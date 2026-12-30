import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  copyFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { unpack } from "../dist/bundle.js";
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
export function setup() {
  const dir = mkdtempSync(join(tmpdir(), "baton-test-"));
  const src = join(dir, "app");
  mkdirSync(src);
  const env = {
    ...process.env,
    HARNESSBATON_HOME: join(dir, "db"),
    GIT_CONFIG_GLOBAL: join(dir, "no-config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_DATE: "2025-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2025-01-01T00:00:00Z",
  };
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const run = (cwd, args, input = "", success = true) => {
    const r = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env,
      encoding: "utf8",
      input,
    });
    assert.equal(
      r.status === 0,
      success,
      args.join(" ") + " " + r.stderr + " " + r.stdout,
    );
    return r.stdout.trim();
  };
  git(src, "init", "-q", "-b", "main");
  git(src, "config", "user.name", "Fixture");
  git(src, "config", "user.email", "fixture@example.invalid");
  const put = (p, s) => writeFileSync(join(src, p), s);
  put("sum.cjs", "module.exports = (a,b) => a\n");
  put(
    "check.cjs",
    "require('node:assert').equal(require('./sum.cjs')(2,3),5)\n",
  );
  put("keep.txt", "untouched\n");
  put("icon.bin", Buffer.from([0, 1, 2]));
  put("AGENTS.md", "Run node check.cjs\n");
  git(src, "add", ".");
  git(src, "commit", "-qm", "Fixture");
  run(src, ["init", "--yes"]);
  return {
    dir,
    src,
    env,
    git,
    run,
    put,
    clean: () => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }),
  };
}
export function scenario(example) {
  const { src, dir, run, git, put, clean } = setup();
  try {
    const zip = join(dir, "session.zip"),
      dst = join(dir, "clean");
    put("sum.cjs", "module.exports = (a,b) => a - b\n");
    git(src, "add", "sum.cjs");
    put("sum.cjs", "module.exports = (a,b) => a - b // TODO add\n");
    put("icon.bin", Buffer.from([0, 8, 3]));
    put("notes.txt", "Approved context");
    put(".env", "TOKEN=do-not-send");
    put("scratch.txt", "unrelated");
    const flags = ["--include", "notes.txt", "--binary"];
    run(src, [
      "checkpoint",
      "--task",
      "Make addition pass",
      "--prompt",
      "Fix sum",
      "--decision",
      "Preserve CommonJS",
      ...flags,
    ]);
    const fail = spawnSync(process.execPath, ["check.cjs"], {
      cwd: src,
      encoding: "utf8",
    });
    assert.equal(fail.status, 1);
    run(src, [
      "checkpoint",
      "--test",
      "node check.cjs failed: -1 != 5",
      ...flags,
    ]);
    const stream =
      [
        { type: "thread.started", thread_id: "demo" },
        {
          type: "item.completed",
          item: {
            type: "command_execution",
            command: "node check.cjs",
            aggregated_output:
              fail.stderr
                .split("\n")
                .find((l) => l.includes("AssertionError")) || "Failed",
            exit_code: 1,
          },
        },
        {
          type: "item.completed",
          item: { type: "reasoning", text: "forbidden" },
        },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n") + '\n{"type":';
    run(src, ["capture", "--from", "codex", ...flags], stream);
    run(src, ["export", "--output", zip]);
    const bytes = readFileSync(zip);
    assert(
      !bytes.includes("forbidden") &&
        !bytes.includes("do-not-send") &&
        !bytes.includes("scratch.txt"),
    );
    const record = unpack(bytes);
    assert(record.meta.incomplete);
    assert.equal(record.events.at(-1).kind, "error");
    assert(record.events.some((e) => e.session === "demo"));
    if (example) copyFileSync(zip, example);
    git(src, "clone", "-q", src, dst);
    run(dst, ["init", "--yes"]);
    run(dst, ["import", zip]);
    run(dst, ["import", zip], "", false);
    run(dst, ["restore", "--dry-run"]);
    assert.equal(git(dst, "status", "--porcelain"), "");
    writeFileSync(join(dst, "keep.txt"), "user work");
    run(dst, ["restore", "--apply", "--yes"], "", false);
    assert.equal(readFileSync(join(dst, "keep.txt"), "utf8"), "user work");
    git(dst, "restore", "keep.txt");
    run(dst, ["restore", "--apply"], "", false);
    run(dst, ["restore", "--apply", "--yes"]);
    assert.equal(git(dst, "diff", "--cached"), git(src, "diff", "--cached"));
    assert.equal(git(dst, "diff", "--binary"), git(src, "diff", "--binary"));
    assert.equal(
      readFileSync(join(dst, "notes.txt"), "utf8"),
      "Approved context",
    );
    assert(!existsSync(join(dst, "scratch.txt")));
    const wt = join(dir, "recovery");
    run(dst, ["restore", "--worktree", wt, "--apply", "--yes"]);
    assert.equal(git(wt, "diff", "--binary"), git(src, "diff", "--binary"));
    const handoff = run(dst, ["switch", "--to", "claude"]);
    assert.match(handoff, /Make addition pass/);
    assert.match(handoff, /failed: -1/);
    assert.match(handoff, /INCOMPLETE/);
    writeFileSync(join(dst, "sum.cjs"), "module.exports = (a,b) => a + b\n");
    execFileSync(process.execPath, ["check.cjs"], { cwd: dst });
    assert.equal(readFileSync(join(dst, "keep.txt"), "utf8"), "untouched\n");
    assert.equal(readFileSync(join(src, "scratch.txt"), "utf8"), "unrelated");
    run(dst, [
      "checkpoint",
      "--done",
      "Make addition pass",
      "--test",
      "node check.cjs passed",
      ...flags,
    ]);
    assert.match(run(dst, ["switch", "--to", "opencode"]), /check.cjs passed/);
    assert.equal(JSON.parse(run(dst, ["list"]))[0].parent, record.meta.id);
  } finally {
    clean();
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  scenario("examples/session.zip");
