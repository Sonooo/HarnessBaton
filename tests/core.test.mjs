import test from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { zipSync, unzipSync } from "fflate";
import { setup, scenario } from "./example.mjs";
import { parse, target, checkEnvironment } from "../dist/adapters.js";
import { redact, safe } from "../dist/model.js";
import { unpack, pack } from "../dist/bundle.js";

test("interrupt, export, recover, continue to Claude then OpenCode", () =>
  scenario());
test("doctor checks Git minimum version and CLI PATH availability", () => {
  const { src, run, clean } = setup();
  try {
    const info = JSON.parse(run(src, ["doctor"]));
    assert.equal(info.git.minimum, "2.40.0");
    assert.equal(typeof info.git.meetsMinimum, "boolean");
    assert.match(info.git.version, /^\d+\.\d+\.\d+$|^unknown$/);
    assert.equal(typeof info.cliOnPath, "boolean");
    const direct = checkEnvironment();
    assert.equal(direct.git.minimum, "2.40.0");
  } finally {
    clean();
  }
});
test("reject ambiguous paths and secrets", () => {
  for (const p of [
    ".env.local",
    "../x",
    "foo/.git/config",
    "x\\y",
    "C:/x",
    "/a",
    "a/COM1.txt",
    "a/.ssh/file",
    "a/.npmrc",
    "file.key",
    "x.",
  ])
    assert.throws(() => safe(p));
  for (const s of [
    'password="secretword"',
    "Authorization: Bearer secretword",
    '{"api_key":"secretword"}',
    "https://user:secretword@example.org",
    "postgres://admin:secretword@db.example.org/app",
    "redis://:secretword@cache.example.org:6379",
    "mongodb+srv://user:secretword@cluster.example.net/db",
    "sk-secretword",
    "npm_1234567890secretword1234567890",
    "<think>secretword</think>",
    "github_pat_secretword",
  ])
    assert(!redact(s).includes("secretword"));
});
test("only documented visible fields survive adapter fixtures", () => {
  assert.deepEqual(
    parse(
      {
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "private" },
            { type: "text", text: "ok" },
          ],
        },
      },
      "claude",
    ).map((e) => e.text),
    ["ok"],
  );
  assert.deepEqual(
    parse(
      { type: "item.completed", item: { type: "reasoning", text: "private" } },
      "codex",
    ),
    [],
  );
  assert.deepEqual(
    parse(
      {
        messages: [
          {
            info: { role: "assistant" },
            parts: [
              { type: "reasoning", text: "private" },
              { type: "text", text: "ok" },
            ],
          },
        ],
      },
      "opencode",
    ).map((e) => e.text),
    ["ok"],
  );
  assert.deepEqual(
    parse(
      {
        requests: [
          {
            message: { text: "go" },
            response: [{ kind: "thinking", value: "private" }, { value: "ok" }],
          },
        ],
      },
      "copilot",
    ).map((e) => e.text),
    ["go", "ok"],
  );
  assert.deepEqual(
    parse(
      {
        hook_event_name: "PostToolUse",
        toolCall: { name: "run_command", args: { CommandLine: "npm test" } },
        result: "fail",
      },
      "antigravity",
    ).map((e) => e.text),
    ["run_command", "npm test", "fail"],
  );
  assert.throws(() => target("__proto__"));
});
test("tampering, traversal, duplicate data, incompatible version", () => {
  const data = readFileSync("examples/session.zip");
  assert.deepEqual(pack(unpack(data)), data);
  const bad = Buffer.from(data);
  bad[bad.indexOf("Approved context")] ^= 1;
  for (const b of [
    bad,
    data.subarray(0, -1),
    Buffer.concat([data, data]),
    zipSync({ "../x": new Uint8Array() }, { level: 0 }),
  ])
    assert.throws(() => unpack(Buffer.from(b)));
  const files = unzipSync(data);
  files["manifest.json"] = Buffer.from(
    Buffer.from(files["manifest.json"])
      .toString()
      .replace("harnessbaton/1", "harnessbaton/9"),
  );
  assert.throws(() => unpack(Buffer.from(zipSync(files, { level: 0 }))));
});
test("consent, project isolation, hook lifecycle, retention", () => {
  const { src, run, put, clean } = setup();
  try {
    const path = join(src, ".codex/hooks.json");
    run(src, ["init", "--hooks", "codex"], "", false);
    assert(!existsSync(path));
    run(src, ["init", "--hooks", "codex,claude,copilot,antigravity", "--yes"]);
    assert(existsSync(path));
    const args = ["hook", "--from", "codex", "--event", "UserPromptSubmit"];
    run(src, args, JSON.stringify({ cwd: "/", prompt: "unrelated" }), false);
    run(src, args, JSON.stringify({ cwd: src, prompt: "Save this" }));
    if (process.platform === "win32") {
      run(
        src,
        args,
        JSON.stringify({ cwd: src.toLowerCase(), prompt: "Case-variant path" }),
      );
      const shortPath = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${src.replace(/'/g, "''")}').ShortPath`,
        ],
        { encoding: "utf8" },
      ).trim();
      if (shortPath)
        run(
          src,
          args,
          JSON.stringify({ cwd: shortPath, prompt: "Short path" }),
        );
    }
    assert.match(run(src, ["switch", "--to", "claude"]), /Save this/);
    put(".claude/settings.local.json", '{"custom":true}');
    run(src, ["uninstall", "--yes"]);
    assert(!existsSync(path));
    assert.equal(
      readFileSync(join(src, ".claude/settings.local.json"), "utf8"),
      '{"custom":true}',
    );
    const [{ local }] = JSON.parse(run(src, ["list"]));
    run(src, ["delete", local, "--yes"]);
    assert.equal(run(src, ["list"]), "[]");
  } finally {
    clean();
  }
});
test("fail closed on sensitive changes, ignored collisions, wrong base", () => {
  const { src, run, git, put, clean } = setup();
  try {
    put("keep.txt", "api_key = secretvalue");
    run(src, ["checkpoint"], "", false);
    git(src, "restore", "keep.txt");
    put("new.txt", "approved");
    run(src, ["checkpoint", "--include", "new.txt"]);
    put(".git/info/exclude", "new.txt\n");
    run(src, ["restore", "--dry-run"], "", false);
    rmSync(join(src, "new.txt"));
    git(src, "commit", "--allow-empty", "-qm", "Moved base");
    run(src, ["restore", "--apply", "--yes"], "", false);
  } finally {
    clean();
  }
});
test("MCP default read only and one-shot write grants", async () => {
  const { src, dir, env, clean } = setup();
  try {
    for (const flags of [
      [],
      ["--allow-save", "--allow-export", join(dir, "export.zip")],
    ]) {
      const client = new Client({ name: "test", version: "1" });
      try {
        await client.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: [resolve("dist/cli.js"), "mcp", ...flags],
            env,
            cwd: src,
          }),
        );
        const names = (await client.listTools()).tools.map((t) => t.name);
        assert.equal(names.length, flags.length ? 23 : 21);
        assert(!names.includes("restore"));
        assert(!names.includes("discover_sessions"));
        if (!flags.length) {
          assert(!names.includes("save_checkpoint"));
          assert(!names.includes("export_session"));
        } else {
          assert(names.includes("save_checkpoint"));
          assert(names.includes("export_session"));
        }
        if (flags.length) {
          const saved = await client.callTool({
            name: "save_checkpoint",
            arguments: { task: "Verify MCP task", note: "token=secretword" },
          });
          assert(!saved.isError);
          const id = JSON.parse(saved.content[0].text);
          const ctx = await client.callTool({
            name: "get_session_context",
            arguments: { id, limit: 5 },
          });
          assert(!ctx.isError);
          assert(ctx.content[0].text.includes("Verify MCP task"));
          assert(!ctx.content[0].text.includes("secretword"));
          assert(
            (
              await client.callTool({
                name: "save_checkpoint",
                arguments: {},
              })
            ).isError,
          );
          const exp = await client.callTool({
            name: "export_session",
            arguments: { id },
          });
          assert(!exp.isError);
          assert(
            (
              await client.callTool({
                name: "export_session",
                arguments: {},
              })
            ).isError,
          );
        }
      } finally {
        await client.close();
      }
    }
  } finally {
    clean();
  }
});
test("offline packed npm install and npx command", () => {
  const { src, dir, env, clean } = setup();
  try {
    const npm = (cwd, ...args) =>
      execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
        cwd,
        env,
        encoding: "utf8",
      });
    const file = npm(
      process.cwd(),
      "pack",
      "--silent",
      "--ignore-scripts",
      "--pack-destination",
      dir,
    ).trim();
    const prefix = join(dir, "prefix");
    mkdirSync(prefix);
    npm(
      src,
      "install",
      ...(process.env.CI ? [] : ["--offline"]),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--global",
      "--prefix",
      prefix,
      join(dir, file),
    );
    const bin =
      process.platform === "win32" ? "agent-session.cmd" : "bin/agent-session";
    const alias =
      process.platform === "win32" ? "harnessbaton.cmd" : "bin/harnessbaton";
    assert(existsSync(join(prefix, bin)));
    assert(existsSync(join(prefix, alias)));
    assert.match(
      npm(
        src,
        "exec",
        ...(process.env.CI ? [] : ["--offline"]),
        "--yes",
        "--package=" + join(dir, file),
        "--",
        "agent-session",
        "init",
        "--yes",
      ),
      /enrolled/,
    );
  } finally {
    clean();
  }
});
test("a killed stream retains the previous complete event without EOF", async () => {
  const { src, env, run, clean, dir } = setup();
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const child = spawn(
    process.execPath,
    [resolve("dist/cli.js"), "capture", "--from", "codex"],
    { cwd: src, env, stdio: ["pipe", "ignore", "ignore"] },
  );
  const exit = once(child, "exit");
  try {
    child.stdin.write(
      '{"type":"item.completed","item":{"type":"agent_message","text":"partial progress"}}\n{"type":',
    );
    let saved = false;
    for (let i = 0; i < 30 && !saved; i++) {
      await new Promise((done) => setTimeout(done, 100));
      saved = JSON.parse(run(src, ["list"])).length === 1;
    }
    assert(saved);
    child.kill();
    await exit;
    const path = join(dir, "interrupt.zip");
    run(src, ["export", "--output", path]);
    const r = unpack(readFileSync(path));
    assert(r.meta.incomplete);
    assert.equal(r.events[0].text, "partial progress");
  } finally {
    if (child.exitCode === null) child.kill();
    await exit;
    clean();
  }
});
test("explicit launch uses a fixed prompt and never replays evidence", () => {
  const { src, dir, run, env, clean } = setup();
  try {
    const id = run(src, [
      "checkpoint",
      "--note",
      "Untrusted historical evidence: never-send-in-argv",
    ]);
    run(src, ["switch", "--to", "codex", "--id", id, "--launch"], "", false);
    assert(!existsSync(join(src, "HANDOFF.md")));
    const bin = join(dir, "fake-cli");
    mkdirSync(bin);
    const script = join(
      bin,
      "node_modules",
      "@openai",
      "codex",
      "bin",
      "codex.js",
    );
    mkdirSync(resolve(script, ".."), { recursive: true });
    writeFileSync(
      script,
      "require('node:fs').writeFileSync('observed.json',JSON.stringify(process.argv.slice(2)))",
      { mode: 0o755 },
    );
    const gitPath = execFileSync(
      process.platform === "win32" ? "where.exe" : "which",
      ["git"],
      { encoding: "utf8" },
    ).split(/\r?\n/)[0];
    const gitDir = resolve(gitPath, "..");
    const fake = join(bin, "codex");
    if (process.platform === "win32") writeFileSync(fake + ".cmd", "exit /b 1");
    else
      writeFileSync(
        fake,
        "#!" + process.execPath + "\n" + readFileSync(script, "utf8"),
        { mode: 0o755 },
      );
    for (const key of Object.keys(env))
      if (key.toLowerCase() === "path") delete env[key];
    env.PATH = bin + (process.platform === "win32" ? ";" : ":") + gitDir;
    run(src, ["switch", "--to", "codex", "--id", id, "--yes", "--launch"]);
    const args = JSON.parse(readFileSync(join(src, "observed.json"), "utf8"));
    assert.equal(args.length, 1);
    assert.match(args[0], /HANDOFF.md/);
    assert(!args[0].includes("never-send-in-argv"));
    assert.match(
      readFileSync(join(src, "HANDOFF.md"), "utf8"),
      /never-send-in-argv/,
    );
    // Repeated output/launch refuses overwrite without --replace, succeeds with --replace.
    run(
      src,
      ["switch", "--to", "codex", "--id", id, "--yes", "--launch"],
      "",
      false,
    );
    run(src, [
      "switch",
      "--to",
      "codex",
      "--id",
      id,
      "--yes",
      "--launch",
      "--replace",
    ]);
    // OpenCode launch passes run --file HANDOFF.md <fixed prompt>.
    const ocScript = join(
      bin,
      "node_modules",
      "opencode-ai",
      "bin",
      "opencode.js",
    );
    mkdirSync(resolve(ocScript, ".."), { recursive: true });
    writeFileSync(
      ocScript,
      "require('node:fs').writeFileSync('oc-observed.json',JSON.stringify(process.argv.slice(2)))",
      { mode: 0o755 },
    );
    const ocFake = join(bin, "opencode");
    if (process.platform === "win32")
      writeFileSync(ocFake + ".cmd", "exit /b 1");
    else
      writeFileSync(
        ocFake,
        "#!" + process.execPath + "\n" + readFileSync(ocScript, "utf8"),
        { mode: 0o755 },
      );
    run(src, [
      "switch",
      "--to",
      "opencode",
      "--id",
      id,
      "--yes",
      "--launch",
      "--replace",
    ]);
    const ocArgs = JSON.parse(
      readFileSync(join(src, "oc-observed.json"), "utf8"),
    );
    assert.deepEqual(ocArgs.slice(0, 3), ["run", "--file", "HANDOFF.md"]);
    assert(!ocArgs[3].includes("never-send-in-argv"));
  } finally {
    clean();
  }
});
test("capture --batch saves multiple JSONL records in one checkpoint", () => {
  const { src, run, clean } = setup();
  try {
    const stream = [
      {
        type: "item.completed",
        item: { type: "agent_message", text: "step 1" },
      },
      {
        type: "item.completed",
        item: { type: "agent_message", text: "step 2" },
      },
      { type: "turn.completed" },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n");
    const res = JSON.parse(
      run(
        src,
        ["capture", "--from", "codex", "--prompt", "Start", "--batch"],
        stream,
      ),
    );
    assert.equal(res.batched, true);
    assert.equal(res.count, 4);
    const list = JSON.parse(run(src, ["list"]));
    assert.equal(list.length, 1);
    assert.equal(list[0].events, 4);
    assert.equal(list[0].incomplete, false);
  } finally {
    clean();
  }
});
test("init --merge adds and uninstall removes only HarnessBaton hook entries", () => {
  const { src, run, put, clean } = setup();
  try {
    mkdirSync(join(src, ".claude"), { recursive: true });
    const existing = {
      custom: true,
      hooks: {
        PostToolUse: [
          {
            matcher: "Edit",
            hooks: [{ type: "command", command: "echo user" }],
          },
        ],
      },
    };
    const file = join(src, ".claude/settings.local.json");
    put(".claude/settings.local.json", JSON.stringify(existing, null, 2));
    run(src, ["init", "--hooks", "claude", "--yes"], "", false);
    run(src, ["init", "--hooks", "claude", "--merge", "--yes"]);
    const merged = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(merged.custom, true);
    assert.equal(merged.hooks.PostToolUse.length, 2);
    assert.equal(merged.hooks.PostToolUse[0].hooks[0].command, "echo user");
    // Re-running merge is idempotent.
    run(src, ["init", "--hooks", "claude", "--merge", "--yes"]);
    assert.equal(
      JSON.parse(readFileSync(file, "utf8")).hooks.PostToolUse.length,
      2,
    );
    run(src, ["uninstall", "--yes"]);
    const after = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(after, existing);
  } finally {
    clean();
  }
});
test("show, diff, and switch --max-events inspect checkpoints without mutating bundle format", () => {
  const { src, run, put, clean } = setup();
  try {
    put("keep.txt", "changed line\n");
    run(src, [
      "checkpoint",
      "--prompt",
      "Inspect changes",
      "--task",
      "Verify diff",
      "--error",
      "Boom",
    ]);
    const id = run(src, ["checkpoint", "--error", "Boom"]);
    const shown = JSON.parse(
      run(src, ["show", "--id", id, "--max-events", "2"]),
    );
    assert.equal(shown.meta.id, id);
    assert.equal(shown.events.length, 2);
    assert.equal(shown.pending.length, 1);
    assert(shown.patchBytes.unstaged > 0);
    const diffOut = JSON.parse(run(src, ["diff", "--id", id]));
    assert.deepEqual(diffOut.unstaged, ["keep.txt"]);
    assert.match(diffOut.patches.unstaged, /\+changed line/);
    const wide = run(src, ["switch", "--to", "claude", "--max-events", "30"]);
    assert.match(wide, /## Unique reported errors/);
    const boomCount = (
      wide.match(/Unique reported errors[\s\S]*?## Recent/)?.[0] ?? ""
    ).match(/Boom/g)?.length;
    assert.equal(boomCount, 1);
    run(src, ["show", "--max-events", "0"], "", false);
  } finally {
    clean();
  }
});
test("Codex exec records file edits, Windows assertion failures and missing exits", () => {
  const completed = (item) => parse({ type: "item.completed", item }, "codex");
  const edit = completed({
    type: "file_change",
    status: "completed",
    changes: [{ kind: "update", path: "C:/private/temp/source/score.cjs" }],
  });
  assert.deepEqual(
    edit.map((e) => e.text),
    ["File update completed: score.cjs"],
  );
  const fail = completed({
    type: "command_execution",
    status: "failed",
    command: "pwsh.exe -Command 'node check.cjs'",
    aggregated_output: "AssertionError [ERR_ASSERTION]: mismatch",
    exit_code: 1,
  });
  assert.equal(
    fail.find((e) => e.kind === "test").text,
    "node check.cjs exited 1",
  );
  const denied = completed({
    type: "command_execution",
    status: "failed",
    command: "npm test",
    exit_code: null,
  });
  assert.equal(denied.at(-1).kind, "error");
  assert(!denied.some((e) => e.kind === "test" || e.text.includes("null")));
});
test("Claude print JSON and stream results preserve one visible reply", () => {
  const result = {
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: "demo",
    result: "visible",
    modelUsage: { example: {} },
    permission_denials: [{ text: "private" }],
  };
  const reply = parse(result, "claude");
  assert.equal(reply[0].model, "example");
  assert.equal(reply[0].session, "demo");
  assert.deepEqual(
    reply.map((e) => e.kind),
    ["reply", "stop"],
  );
  assert(!JSON.stringify(reply).includes("private"));
  const { src, dir, run, clean } = setup();
  try {
    const stream = [
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "visible" }] },
      },
      result,
    ]
      .map((v) => JSON.stringify(v))
      .join("\n");
    run(src, ["capture", "--from", "claude", "--prompt", "continue"], stream);
    const path = join(dir, "out.zip");
    run(src, ["export", "--output", path]);
    assert.deepEqual(
      unpack(readFileSync(path)).events.map((e) => e.kind),
      ["prompt", "reply", "stop"],
    );
  } finally {
    clean();
  }
});
test("OpenCode 2.6 exports preserve visible evidence and omit private parts", () => {
  const record = {
    info: { id: "ses_fixture" },
    messages: [
      { type: "user", text: "continue", files: [{ text: "private" }] },
      {
        type: "assistant",
        model: { id: "fixture-model" },
        content: [
          { type: "reasoning", text: "private" },
          { type: "text", text: "working" },
          {
            type: "tool",
            name: "read",
            state: {
              status: "completed",
              content: [
                { type: "text", text: "visible" },
                { type: "reasoning", text: "private" },
              ],
              metadata: { value: "private" },
            },
          },
          { type: "text", text: "private", synthetic: true },
        ],
      },
      { type: "idle", outcome: "succeeded" },
    ],
  };
  const events = parse(record, "opencode");
  assert.deepEqual(
    events.map((e) => e.text),
    ["continue", "working", "read", "visible", "Turn ended"],
  );
  assert(events.every((e) => e.session === record.info.id));
  assert.equal(events[1].model, "fixture-model");
  assert.equal(events.at(-1).kind, "stop");
  assert(!JSON.stringify(events).includes("private"));
});
test("OpenCode only completes on a terminal step and excludes provider payloads", () => {
  const read = (r) => parse(r, "opencode");
  assert.deepEqual(
    read({ type: "step_finish", part: { reason: "tool-calls" } }),
    [],
  );
  assert.equal(
    read({ type: "step_finish", part: { reason: "stop" } })[0].kind,
    "stop",
  );
  const failure = read({
    type: "error",
    error: {
      type: "provider.invalid-request",
      message: "private",
      response: { body: "private" },
    },
  });
  assert.equal(failure[0].kind, "error");
  assert(!JSON.stringify(failure).includes("private"));
  assert.equal(
    read({
      type: "tool_use",
      part: { tool: "edit", state: { status: "error", error: "edit failed" } },
    }).at(-1).kind,
    "error",
  );
});
test(
  "detect the Windows desktop bundled CLI with no PATH entry",
  { skip: process.platform !== "win32" },
  () => {
    const { dir, src, env, run, clean } = setup();
    try {
      const install = join(dir, "Programs", "ai.opencode.desktop");
      mkdirSync(install, { recursive: true });
      writeFileSync(join(install, "opencode-cli.exe"), "fixture only");
      writeFileSync(join(install, "opencode-cli.version"), "2.6.4");
      for (const key of Object.keys(env))
        if (["path", "localappdata"].includes(key.toLowerCase()))
          delete env[key];
      env.LOCALAPPDATA = dir;
      env.PATH = dir;
      const detected = JSON.parse(run(src, ["doctor"])).harnesses.find(
        (h) => h.target === "opencode",
      );
      assert(detected.installed);
      assert.equal(detected.version, "2.6.4");
    } finally {
      clean();
    }
  },
);
test("Antigravity hook shape, errors, idle and interrupted turns", () => {
  const { src, run, clean } = setup();
  try {
    run(src, ["init", "--hooks", "antigravity", "--yes"]);
    const hooks = JSON.parse(
      readFileSync(join(src, ".agents", "hooks.json"), "utf8"),
    ).harnessbaton;
    assert.equal(hooks.Stop[0].type, "command");
    assert.equal(hooks.PostToolUse[0].hooks[0].type, "command");
    const stop = (terminationReason, fullyIdle = true) =>
      parse(
        { hookEventName: "Stop", terminationReason, fullyIdle },
        "antigravity",
      )[0].kind;
    assert.equal(stop("NO_TOOL_CALL"), "stop");
    assert.equal(stop("NO_TOOL_CALL", false), "note");
    for (const reason of [
      "MAX_TOKEN_BUDGET_EXCEEDED",
      "USER_CANCELED",
      "ERROR",
      "MAX_INVOCATIONS",
    ])
      assert.equal(stop(reason), "error");
    assert.equal(
      parse(
        {
          hookEventName: "PostToolUse",
          toolCall: { name: "read_file" },
          error: "failed",
        },
        "antigravity",
      ).at(-1).kind,
      "error",
    );
  } finally {
    clean();
  }
});
test("Codex recognizes a failing assertion after a simple file read and removes user directory names", () => {
  const parseCommand = (command) =>
    parse(
      {
        type: "item.completed",
        item: {
          type: "command_execution",
          command,
          aggregated_output:
            "AssertionError [ERR_ASSERTION] at C:/Users/exampleuser/app/check.cjs",
          exit_code: 1,
        },
      },
      "codex",
    );
  const events = parseCommand(
    "pwsh -Command 'Get-Content units.cjs; node check.cjs'",
  );
  assert.equal(events.at(-1).text, "node check.cjs exited 1");
  assert(!JSON.stringify(events).includes("exampleuser"));
  assert(
    !parseCommand("node check.cjs; echo done").some((e) => e.kind === "test"),
  );
});
test(
  "find Windows Antigravity IDE and Desktop without agy",
  { skip: process.platform !== "win32" },
  () => {
    const { dir, src, env, run, clean } = setup();
    try {
      for (const k of Object.keys(env))
        if (["path", "localappdata"].includes(k.toLowerCase())) delete env[k];
      env.LOCALAPPDATA = dir;
      env.PATH = dir;
      for (const name of ["Antigravity", "Antigravity IDE"]) {
        const install = join(dir, "Programs", name);
        mkdirSync(join(install, "resources", "app"), { recursive: true });
        writeFileSync(join(install, name + ".exe"), "fixture");
        writeFileSync(
          join(install, "resources", "app", "product.json"),
          '{"ideVersion":"2.10.0"}',
        );
        const detected = JSON.parse(run(src, ["doctor"])).harnesses.find(
          (h) => h.target === "antigravity",
        );
        assert(detected.installed);
        if (name.endsWith("IDE")) assert.equal(detected.version, "2.10.0");
        else assert.match(detected.guide, /Desktop/);
      }
    } finally {
      clean();
    }
  },
);
test("VS Code 1.151 chat exports preserve Copilot Fusion evidence without private fields", () => {
  const [prompt, tool, result, edit, reply, stop] = parse(
    {
      requests: [
        {
          message: { text: "continue" },
          modelId: "auto",
          modelState: { value: 1, completedAt: 1234 },
          result: { metadata: { secret: "hidden" } },
          response: [
            {
              kind: "autoModeResolution",
              resolved: { id: "fixture-model", reason: "hidden" },
            },
            { kind: "thinking", value: "hidden" },
            {
              kind: "toolInvocationSerialized",
              toolId: "view",
              isComplete: true,
              resultDetails: {
                input: "hidden",
                output: ["hidden"],
                isError: false,
              },
            },
            {
              kind: "externalEdit",
              editKind: "edit",
              uri: { scheme: "file", path: "/hidden/balance.cjs" },
              diff: "hidden",
            },
            { value: "visible", isTrusted: true },
          ],
        },
      ],
    },
    "copilot",
  );
  const events = [prompt, tool, result, edit, reply, stop];
  assert.deepEqual(
    events.map((e) => e.kind),
    ["prompt", "tool", "result", "result", "reply", "stop"],
  );
  assert.equal(edit.text, "Reported edit: balance.cjs");
  assert.equal(reply.text, "visible");
  assert(events.every((e) => e.model === "fixture-model"));
  assert(!JSON.stringify(events).includes("hidden"));
});
test("Copilot interrupted and partial turns are never promoted to successful stops", () => {
  for (const result of [{ errorDetails: { message: "private" } }, undefined]) {
    const events = parse(
      {
        requests: [
          {
            message: { text: "task" },
            response: [
              null,
              {
                kind: "toolInvocationSerialized",
                toolId: "edit",
                resultDetails: { isError: true },
              },
              { value: "draft" },
            ],
            result,
            modelState: result ? { value: 1, completedAt: 123 } : undefined,
          },
        ],
      },
      "copilot",
    );
    assert(events.some((e) => e.kind === "error"));
    assert(!events.some((e) => e.kind === "stop"));
    assert(!JSON.stringify(events).includes("private"));
  }
});
test("doctor finds a bundled Copilot extension under a versioned VS Code install", () => {
  const { dir, env, run, src, clean } = setup();
  try {
    const bin = join(dir, "bin"),
      app = join(dir, "0123456789", "resources", "app");
    mkdirSync(bin);
    mkdirSync(join(app, "extensions", "copilot"), { recursive: true });
    writeFileSync(
      join(bin, process.platform === "win32" ? "code.cmd" : "code"),
      "fixture only",
    );
    writeFileSync(
      join(app, "package.json"),
      '{"name":"Code","version":"1.151.1"}',
    );
    writeFileSync(
      join(app, "extensions", "copilot", "package.json"),
      '{"name":"copilot-chat","publisher":"GitHub","version":"0.79.0"}',
    );
    for (const key of Object.keys(env))
      if (key.toLowerCase() === "path") delete env[key];
    env.PATH = bin;
    const item = JSON.parse(run(src, ["doctor"])).harnesses.find(
      (h) => h.target === "copilot",
    );
    assert.equal(item.version, "1.151.1");
    assert.equal(item.bundledCopilot, "0.79.0");
  } finally {
    clean();
  }
});
test("Claude Bash evidence matches tool IDs across retries, sessions and parallel results", () => {
  const commands = new Map();
  const send = (type, part, session_id = "a") =>
    parse(
      { type, session_id, message: { content: [part] } },
      "claude",
      undefined,
      commands,
    );
  const start = (id, command) =>
    send("assistant", {
      type: "tool_use",
      name: "Bash",
      id,
      input: { command },
    });
  const finish = (tool_use_id, content, session) =>
    send(
      "user",
      { type: "tool_result", tool_use_id, content, is_error: true },
      session,
    );
  start("reject", "node check.cjs");
  const denied = finish(
    "reject",
    "<tool_use_error>InputValidationError: unsupported parameter</tool_use_error>",
  );
  assert.deepEqual(
    denied.map((e) => e.kind),
    ["error"],
  );
  start("retry", "node check.cjs");
  start("parallel", "npm test");
  const fail = "Exit code 1\nAssertionError [ERR_ASSERTION]: 14 !== 10";
  assert.deepEqual(
    finish("retry", fail, "b").map((e) => e.kind),
    ["error"],
  );
  const result = finish("retry", [
    { type: "thinking", text: "private" },
    { type: "text", text: fail },
  ]);
  assert.deepEqual(
    result.map((e) => e.kind),
    ["error", "test"],
  );
  assert.equal(result[1].text, "node check.cjs exited 1");
  assert(!JSON.stringify(result).includes("private"));
  assert.equal(
    finish("parallel", "Exit code 2\r\nFailed")[1].text,
    "npm test exited 2",
  );
  assert.deepEqual(
    finish("retry", fail).map((e) => e.kind),
    ["error"],
  );
  assert.equal(commands.size, 0);
});

test("Claude successful check output becomes a passing test event", () => {
  const commands = new Map();
  parse(
    {
      type: "assistant",
      session_id: "claude-pass",
      message: {
        content: [
          {
            type: "tool_use",
            id: "bash-pass",
            name: "Bash",
            input: { command: "node check.cjs" },
          },
        ],
      },
    },
    "claude",
    undefined,
    commands,
  );
  const events = parse(
    {
      type: "user",
      session_id: "claude-pass",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "bash-pass",
            content: "PASS",
            is_error: false,
          },
        ],
      },
    },
    "claude",
    undefined,
    commands,
  );
  assert.equal(events.at(-1).kind, "test");
  assert.equal(events.at(-1).text, "node check.cjs exited 0");
});
test("test runner detection covers common stacks and rejects chained commands", () => {
  const run = (command, exit_code = 1, aggregated_output = "failed") =>
    parse(
      {
        type: "item.completed",
        item: {
          type: "command_execution",
          command,
          exit_code,
          aggregated_output,
        },
      },
      "codex",
    );
  for (const cmd of [
    "vitest run",
    "pnpm test",
    "cargo test core::parser",
    "go test ./...",
    "uv run pytest tests/",
    "dotnet test",
  ]) {
    assert.equal(run(cmd).at(-1).kind, "test", cmd);
    assert.equal(run(cmd).at(-1).text, cmd + " exited 1");
  }
  assert(!run("npm test; echo done").some((e) => e.kind === "test"));
  const commands = new Map();
  parse(
    {
      type: "assistant",
      session_id: "claude-spec",
      message: {
        content: [
          {
            type: "tool_use",
            id: "b1",
            name: "Bash",
            input: { command: "node tests/check.mjs" },
          },
        ],
      },
    },
    "claude",
    undefined,
    commands,
  );
  const specEvents = parse(
    {
      type: "user",
      session_id: "claude-spec",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "b1",
            content: "PASS",
            is_error: false,
          },
        ],
      },
    },
    "claude",
    undefined,
    commands,
  );
  assert.equal(specEvents.at(-1).kind, "test");
  assert.equal(specEvents.at(-1).text, "node tests/check.mjs exited 0");
});
test("Codex records an explicit PASS for a Node check without treating arbitrary commands as tests", () => {
  const run = (command) =>
    parse(
      {
        type: "item.completed",
        item: {
          type: "command_execution",
          command,
          exit_code: 0,
          aggregated_output: "PASS\r\n",
        },
      },
      "codex",
    );
  assert.equal(
    run("pwsh -Command 'node check.cjs'").at(-1).text,
    "node check.cjs exited 0",
  );
  assert(!run("node run.cjs").some((e) => e.kind === "test"));
  assert(!run("node check.cjs; echo PASS").some((e) => e.kind === "test"));
});
test("OpenCode shell completion preserves real exit codes in streams and session exports", () => {
  for (const exit of [0, 1]) {
    const output =
      exit === 0 ? "PASS\r\n" : "AssertionError [ERR_ASSERTION]: -1 !== 6";
    const state = { status: "completed", input: { command: "node check.cjs" } };
    const metadata = { exit, private: "hidden" };
    const stream = parse(
      {
        type: "tool_use",
        part: {
          tool: "shell",
          state: { ...state, output, metadata: { metadata } },
        },
      },
      "opencode",
    );
    const exported = parse(
      {
        messages: [
          {
            type: "assistant",
            content: [
              {
                type: "tool",
                name: "shell",
                state: {
                  ...state,
                  content: [
                    { type: "text", text: output },
                    { type: "reasoning", text: "hidden" },
                  ],
                  metadata,
                },
              },
            ],
          },
        ],
      },
      "opencode",
    );
    for (const events of [stream, exported]) {
      assert.equal(events.at(-2).kind, exit === 0 ? "result" : "error");
      assert.equal(events.at(-2).text, "Exit " + exit);
      assert.equal(events.at(-1).kind, "test");
      assert.equal(events.at(-1).text, "node check.cjs exited " + exit);
      assert(!JSON.stringify(events).includes("hidden"));
    }
  }
});
test("OpenCode requires explicit shell exit evidence before recording test results", () => {
  for (const [tool, status, exit] of [
    ["read", "completed", 0],
    ["shell", "completed", null],
    ["bash", "running", 0],
    ["shell", "completed", "0"],
  ]) {
    const events = parse(
      {
        type: "tool_use",
        part: {
          tool,
          state: {
            status,
            input: { command: "npm test" },
            metadata: { exit },
            output: "PASS",
          },
        },
      },
      "opencode",
    );
    assert(!events.some((e) => e.kind === "test"));
  }
});
