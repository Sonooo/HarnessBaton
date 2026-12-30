import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { unzipSync } from "fflate";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { setup } from "./example.mjs";
import { unpack } from "../dist/bundle.js";
import {
  createBundleV2FromStore,
  packV2,
  unpackAny,
  unpackV2,
  upgradeV1ToV2,
} from "../dist/bundle-v2.js";
import {
  encryptBundle,
  decryptBundle,
  isEncryptedBundle,
} from "../dist/crypto.js";
import { buildContextIndex } from "../dist/context.js";
import {
  discoverSessions,
  loadDiscoveredSession,
  parseOpenCodeExport,
} from "../dist/discover.js";
import {
  compatibilityMatrix,
  PRIMARY_HARNESSES,
  selectStrategy,
} from "../dist/registry.js";
import { Store } from "../dist/store.js";

test("v2 bundle contains all universal files, checksums, and upgrades v1 transparently", () => {
  const v1Bytes = readFileSync("examples/session.zip");
  const v1 = unpack(v1Bytes);
  const upgraded = upgradeV1ToV2(v1);
  const packed = packV2(upgraded);
  const entries = unzipSync(packed);
  for (const name of [
    "manifest.json",
    "conversation.jsonl",
    "session.json",
    "context.json",
    "timeline.jsonl",
    "tool-calls.jsonl",
    "tool-results.jsonl",
    "terminal-history.jsonl",
    "tasks.json",
    "decisions.md",
    "tests.json",
    "workspace.json",
    "staged.patch",
    "unstaged.patch",
    "HANDOFF.md",
    "CONTEXT.md",
    "checksums.json",
    "snapshots/index.json",
  ])
    assert(Object.hasOwn(entries, name), `missing ${name}`);
  const round = unpackV2(packed);
  assert.equal(round.manifest.format, "harnessbaton/2");
  assert.equal(round.messages.length, v1.events.length);
  const autoV1 = unpackAny(v1Bytes);
  assert.equal(autoV1.version, 1);
  const autoV2 = unpackAny(packed);
  assert.equal(autoV2.version, 2);
  // Tampering fails checksum validation.
  const bad = Buffer.from(packed);
  bad[bad.indexOf("Approved context")] ^= 1;
  assert.throws(() => unpackV2(bad));
  // Save synthetic v2 example if requested.
  if (process.env.WRITE_V2_EXAMPLE === "1")
    writeFileSync("examples/session.v2.zip", packed);
});

test("encrypted bundles protect contents and reject wrong passphrases or tampering", () => {
  const plain = readFileSync("examples/session.zip");
  const enc = encryptBundle(plain, "correct-horse-battery-staple");
  assert(isEncryptedBundle(enc));
  assert(!enc.includes("Approved context"));
  assert.deepEqual(decryptBundle(enc, "correct-horse-battery-staple"), plain);
  assert.throws(() => decryptBundle(enc, "wrong-passphrase"));
  const bad = Buffer.from(enc);
  bad[bad.length - 1] ^= 0xff;
  assert.throws(() => decryptBundle(bad, "correct-horse-battery-staple"));
});

test("CLI export --full --encrypt and import round-trip encrypted v2 bundles", () => {
  const { src, dir, env, run, put, clean } = setup();
  try {
    put("notes.txt", "encrypted note");
    run(src, [
      "checkpoint",
      "--prompt",
      "Build auth",
      "--decision",
      "Use scrypt",
      "--task",
      "Add tests",
      "--include",
      "notes.txt",
    ]);
    const zip = join(dir, "full.enc.zip");
    const runEnv = { ...env, HB_PASS: "super-secret-pass-42" };
    const r1 = spawnSync(
      process.execPath,
      [
        resolve("dist/cli.js"),
        "export",
        "--full",
        "--encrypt",
        "--passphrase-env",
        "HB_PASS",
        "--output",
        zip,
      ],
      { cwd: src, env: runEnv, encoding: "utf8" },
    );
    assert.equal(r1.status, 0, r1.stderr);
    const bytes = readFileSync(zip);
    assert(isEncryptedBundle(bytes));
    assert(!bytes.includes("Build auth"));
    const dst = join(dir, "dst");
    execFileSync("git", ["clone", "-q", src, dst], { env });
    run(dst, ["init", "--yes"]);
    const r2 = spawnSync(
      process.execPath,
      [resolve("dist/cli.js"), "import", zip, "--passphrase-env", "HB_PASS"],
      { cwd: dst, env: runEnv, encoding: "utf8" },
    );
    assert.equal(r2.status, 0, r2.stderr);
    const out = JSON.parse(r2.stdout);
    assert.equal(out.format, "harnessbaton/2");
    assert.equal(out.encrypted, true);
    assert.match(run(dst, ["history"]), /Build auth/);
  } finally {
    clean();
  }
});

test("context engine preserves early requirements and verification codes under tight budgets", () => {
  const messages = [];
  let prev = null;
  for (let i = 1; i <= 120; i++) {
    const id = `msg_${String(i).padStart(4, "0")}`;
    const text =
      i === 1
        ? "Original goal: implement feature X. Verification code HB-VERIFY-9274."
        : i === 2
          ? "Decision: keep SQLite offline with zero cloud sync."
          : i === 5
            ? "Task: pass integration suite"
            : i === 12
              ? "Error: AssertionError on line 42"
              : `Turn ${i}: ` + "padding discussion content ".repeat(18);
    messages.push({
      schemaVersion: "2.0",
      messageId: id,
      sessionId: "s1",
      parentMessageId: prev,
      sequence: i,
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      role: i % 2 === 1 ? "user" : "assistant",
      kind:
        i === 1
          ? "prompt"
          : i === 2
            ? "decision"
            : i === 5
              ? "task"
              : i === 12
                ? "error"
                : i % 2 === 1
                  ? "prompt"
                  : "reply",
      sourceHarness: "codex",
      content: [{ type: "text", text }],
      attachments: [],
      toolCalls: [],
      metadata: {},
      contentHash: String(i).padStart(64, "0"),
    });
    prev = id;
  }
  const { index, activeMessages } = buildContextIndex({
    messages,
    budgetTokens: 2500,
  });
  assert(index.totalMessages === 120);
  assert(index.omittedMessages > 0);
  assert(index.chunks.length >= 5);
  assert(activeMessages.some((m) => m.messageId === "msg_0001"));
  assert(activeMessages.some((m) => m.messageId === "msg_0002"));
  assert(activeMessages.some((m) => m.messageId === "msg_0005"));
  assert(activeMessages.some((m) => m.messageId === "msg_0120"));
  assert(index.originalRequirements[0].text.includes("HB-VERIFY-9274"));
});

test("discovery adapters read allowlisted fields and block private provider data", () => {
  const { src, dir, clean } = setup();
  const prevCodex = process.env.CODEX_HOME;
  try {
    const codexHome = join(dir, "codex-home");
    const dayDir = join(codexHome, "sessions", "2026", "01", "01");
    mkdirSync(dayDir, { recursive: true });
    writeFileSync(
      join(dayDir, "rollout-demo.jsonl"),
      [
        {
          timestamp: "2026-01-01T10:00:00Z",
          type: "session_meta",
          payload: {
            id: "codex-demo-123",
            cwd: src,
            base_instructions: "HIDDEN_BASE_INSTRUCTIONS",
          },
        },
        {
          timestamp: "2026-01-01T10:00:01Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "developer",
            content: [{ type: "input_text", text: "HIDDEN_DEVELOPER_PROMPT" }],
          },
        },
        {
          timestamp: "2026-01-01T10:00:02Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: "Implement feature with code HB-CODEX-771 and api_key=secretvalue",
              },
            ],
          },
        },
        {
          timestamp: "2026-01-01T10:00:03Z",
          type: "event_msg",
          payload: {
            type: "item_completed",
            item: { type: "reasoning", text: "HIDDEN_REASONING" },
          },
        },
        {
          timestamp: "2026-01-01T10:00:04Z",
          type: "event_msg",
          payload: {
            type: "item_completed",
            item: {
              type: "command_execution",
              command: "npm test",
              aggregated_output: "1 failing",
              exit_code: 1,
            },
          },
        },
        {
          timestamp: "2026-01-01T10:00:05Z",
          type: "event_msg",
          payload: {
            type: "token_count",
            rate_limits: { secret: "HIDDEN_RATE" },
          },
        },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    );
    process.env.CODEX_HOME = codexHome;
    const found = discoverSessions({ from: "codex", project: src });
    assert.equal(found.length, 1);
    assert.equal(found[0].sessionId, "codex-demo-123");
    assert.equal(found[0].status, "interrupted");
    const loaded = loadDiscoveredSession("codex", "codex-demo-123", src);
    const dumped = JSON.stringify(loaded);
    assert(dumped.includes("HB-CODEX-771"));
    assert(!dumped.includes("HIDDEN_BASE_INSTRUCTIONS"));
    assert(!dumped.includes("HIDDEN_DEVELOPER_PROMPT"));
    assert(!dumped.includes("HIDDEN_REASONING"));
    assert(!dumped.includes("HIDDEN_RATE"));
    assert(!dumped.includes("secretvalue"));
    assert(loaded.redactedCount >= 1);
    assert.equal(loaded.terminalHistory.length, 1);
    assert.equal(loaded.terminalHistory[0].exitCode, 1);

    // OpenCode export parser omits reasoning and preserves exit code.
    const oc = parseOpenCodeExport({
      info: { id: "ses_demo", title: "OC Test", directory: src },
      messages: [
        {
          type: "user",
          text: "Check OC parser",
        },
        {
          type: "assistant",
          model: { id: "model-x" },
          content: [
            { type: "reasoning", text: "HIDDEN_OC_REASONING" },
            { type: "text", text: "Visible OC reply" },
            {
              type: "tool",
              name: "shell",
              state: {
                status: "completed",
                input: { command: "node check.cjs" },
                output: "PASS",
                metadata: { exit: 0 },
              },
            },
          ],
        },
        { type: "idle", outcome: "succeeded" },
      ],
    });
    assert.equal(oc.status, "completed");
    assert(!JSON.stringify(oc).includes("HIDDEN_OC_REASONING"));
    assert.equal(oc.terminalHistory[0].exitCode, 0);
  } finally {
    if (prevCodex === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodex;
    clean();
  }
});

test("all 56 directional harness pairs have honest strategies and 8-harness migration keeps continuity", () => {
  const matrix = compatibilityMatrix();
  assert.equal(matrix.length, 56);
  for (const from of PRIMARY_HARNESSES) {
    for (const to of PRIMARY_HARNESSES) {
      if (from === to) continue;
      const row = matrix.find((r) => r.from === from && r.to === to);
      assert(row, `missing ${from} -> ${to}`);
      assert.equal(row.destinationNativeImport, false);
      assert.equal(row.strategy, "C");
      assert.equal(row.uiVisibleHistory, false);
      assert.equal(row.modelContextAvailable, true);
    }
  }
  assert.equal(
    selectStrategy("opencode", "opencode", { hasOpenCodeNativeExport: true })
      .strategy,
    "A",
  );
  // 8-harness chain: Codex -> Claude -> Antigravity -> OpenCode -> Copilot -> Cursor -> Gemini -> Copilot CLI -> Codex.
  const { src, env, run, put, clean } = setup();
  const prevHome = process.env.HARNESSBATON_HOME;
  try {
    process.env.HARNESSBATON_HOME = env.HARNESSBATON_HOME;
    put("sum.cjs", "module.exports = (a,b) => a - b\n");
    const stream = JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text: "Started in Codex" },
    });
    run(
      src,
      [
        "capture",
        "--from",
        "codex",
        "--prompt",
        "Fix sum. Verification code HB-HOP-5512",
      ],
      stream,
    );
    run(src, [
      "checkpoint",
      "--decision",
      "Keep CommonJS module",
      "--task",
      "Pass check.cjs",
      "--error",
      "AssertionError: -1 !== 5",
    ]);
    for (const hop of [
      "claude",
      "antigravity",
      "opencode",
      "copilot",
      "cursor",
      "gemini",
      "copilot-cli",
      "codex",
    ]) {
      const preview = run(src, [
        "switch",
        "--to",
        hop,
        "--full",
        "--yes",
        "--replace",
      ]);
      assert.match(preview, /Strategy C/);
      assert(existsSync(join(src, "CONTEXT.md")));
      assert(existsSync(join(src, "HANDOFF.md")));
      assert(
        readFileSync(join(src, "CONTEXT.md"), "utf8").includes("HB-HOP-5512"),
      );
    }
    const store = new Store(realpathSync.native(src));
    const s = store.getSession();
    assert(s);
    for (const h of PRIMARY_HARNESSES)
      assert(s.harnessesUsed.includes(h), `missing ${h} in harnessesUsed`);
    // FTS5 search finds early code and rejects duplicate lock.
    const hits = store.searchMessages(s.sessionId, "HB-HOP-5512");
    assert.equal(hits.length, 1);
    store.acquireLock(s.sessionId, "holder-1");
    assert.throws(() => store.acquireLock(s.sessionId, "holder-2"));
    store.releaseLock(s.sessionId, "holder-1");
    store.db.close();
  } finally {
    if (prevHome === undefined) delete process.env.HARNESSBATON_HOME;
    else process.env.HARNESSBATON_HOME = prevHome;
    clean();
  }
});

test("v2 MCP tools support FTS5 search, pagination, context retrieval, and discover gate", async () => {
  const { src, dir, env, run, put, clean } = setup();
  try {
    put("notes.txt", "extra note");
    run(src, [
      "checkpoint",
      "--prompt",
      "Build widget. Code HB-MCP-8831",
      "--decision",
      "Use strict TS",
      "--task",
      "Ship MCP v2",
      "--error",
      "Rejected regex approach",
      "--test",
      "node check.cjs exited 1",
      "--include",
      "notes.txt",
    ]);
    const client = new Client({ name: "v2-test", version: "1" });
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [resolve("dist/cli.js"), "mcp", "--allow-discover"],
          env,
          cwd: src,
        }),
      );
      const names = (await client.listTools()).tools.map((t) => t.name);
      for (const expected of [
        "list_harnesses",
        "discover_sessions",
        "list_sessions",
        "get_full_conversation",
        "get_conversation_messages",
        "get_recent_messages",
        "search_conversation",
        "get_message_by_id",
        "get_related_context",
        "get_session_timeline",
        "get_original_requirements",
        "get_decisions",
        "get_pending_tasks",
        "get_failed_attempts",
        "get_tool_history",
        "get_file_history",
        "get_test_history",
        "get_workspace_status",
        "get_session_lineage",
        "preview_migration",
      ])
        assert(names.includes(expected), `missing MCP tool ${expected}`);

      const search = await client.callTool({
        name: "search_conversation",
        arguments: { query: "HB-MCP-8831" },
      });
      assert(!search.isError);
      assert(search.content[0].text.includes("HB-MCP-8831"));
      const parsedHits = JSON.parse(search.content[0].text);
      const byId = await client.callTool({
        name: "get_message_by_id",
        arguments: { messageId: parsedHits[0].messageId },
      });
      assert(!byId.isError);
      assert(byId.content[0].text.includes("HB-MCP-8831"));

      const reqs = await client.callTool({
        name: "get_original_requirements",
        arguments: {},
      });
      assert(reqs.content[0].text.includes("HB-MCP-8831"));
      const decs = await client.callTool({
        name: "get_decisions",
        arguments: {},
      });
      assert(decs.content[0].text.includes("strict TS"));
      const fails = await client.callTool({
        name: "get_failed_attempts",
        arguments: {},
      });
      assert(fails.content[0].text.includes("Rejected regex"));
      const tests = await client.callTool({
        name: "get_test_history",
        arguments: {},
      });
      assert(tests.content[0].text.includes("check.cjs exited 1"));
      const files = await client.callTool({
        name: "get_file_history",
        arguments: { file: "notes.txt" },
      });
      assert(files.content[0].text.includes("notes.txt"));
      const preview = await client.callTool({
        name: "preview_migration",
        arguments: { to: "antigravity" },
      });
      assert(preview.content[0].text.includes("Strategy C"));
      const rel = await client.callTool({
        name: "get_related_context",
        arguments: { query: "notes.txt" },
      });
      assert(!rel.isError);
    } finally {
      await client.close();
    }
  } finally {
    clean();
  }
});

test("CLI compatibility, inspect, history, and restore --full --dry-run work end to end", () => {
  const { src, run, clean } = setup();
  try {
    const compat = JSON.parse(
      run(src, ["compatibility", "--from", "codex", "--to", "claude"]),
    );
    assert.equal(compat.matrix.length, 1);
    assert.equal(compat.matrix[0].strategy, "C");
    const id = run(src, ["checkpoint", "--prompt", "CLI check"]);
    const hist = JSON.parse(run(src, ["history", "--project", "."]));
    assert.equal(hist.length, 1);
    const insp = JSON.parse(run(src, ["inspect", id]));
    assert.equal(insp.stats.messages, 1);
    assert.match(run(src, ["restore", "--full", "--dry-run"]), /Checks passed/);
  } finally {
    clean();
  }
});

test("cursor, gemini, and copilot-cli discovery, redaction, and hook merge lifecycle work end to end", () => {
  const { src, dir, run, put, clean } = setup();
  const prevCursor = process.env.CURSOR_HOME;
  const prevGemini = process.env.GEMINI_HOME;
  const prevCopilot = process.env.COPILOT_HOME;
  try {
    // Cursor chat fixture
    const cursorDir = join(dir, "cursor-home", "chats", "demo");
    mkdirSync(cursorDir, { recursive: true });
    writeFileSync(
      join(cursorDir, "chat.jsonl"),
      [
        {
          session_id: "cur-1",
          cwd: src,
          hook_event_name: "beforeSubmitPrompt",
          prompt: "Fix Cursor bug HB-CUR-101\napi_key=secretvalue",
        },
        {
          session_id: "cur-1",
          role: "system",
          content: "HIDDEN_CURSOR_SYSTEM",
        },
        {
          session_id: "cur-1",
          hook_event_name: "afterShellExecution",
          command: "npm test",
          output: "1 failing",
          exit_code: 1,
        },
        {
          session_id: "cur-1",
          hook_event_name: "stop",
          last_assistant_message: "Done checking Cursor",
          status: "completed",
        },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    );
    process.env.CURSOR_HOME = join(dir, "cursor-home");

    // Gemini CLI session fixture
    const geminiDir = join(dir, "gemini-home", "tmp", "hash123", "chats");
    mkdirSync(geminiDir, { recursive: true });
    writeFileSync(
      join(geminiDir, "session-gem-1.jsonl"),
      [
        { type: "session_metadata", sessionId: "gem-1", cwd: src },
        { type: "user", content: "Solve Gemini task HB-GEM-202" },
        {
          type: "gemini",
          model: "gemini-pro",
          thoughts: ["HIDDEN_GEMINI_THOUGHT"],
          content: [
            { thought: true, text: "HIDDEN_PART" },
            { text: "Visible Gemini reply" },
          ],
          toolCalls: [
            {
              id: "g-tc-1",
              name: "run_shell_command",
              args: { command: "pytest" },
              status: "error",
              resultDisplay: "1 failed",
            },
          ],
        },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    );
    process.env.GEMINI_HOME = join(dir, "gemini-home");

    // Copilot CLI events.jsonl fixture
    const copilotDir = join(dir, "copilot-home", "session-state", "cop-1");
    mkdirSync(copilotDir, { recursive: true });
    writeFileSync(
      join(copilotDir, "events.jsonl"),
      [
        {
          type: "session.start",
          timestamp: "2026-01-01T10:00:00Z",
          data: {
            sessionId: "cop-1",
            selectedModel: "gpt-5",
            context: { gitRoot: src, cwd: src },
          },
        },
        {
          type: "system.message",
          data: { role: "system", content: "HIDDEN_COPILOT_SYS" },
        },
        {
          type: "instruction.update",
          data: { content: "HIDDEN_COPILOT_INST" },
        },
        {
          type: "user.message",
          data: { messageId: "cm-1", content: "Fix CLI HB-COP-303" },
        },
        {
          type: "assistant.message",
          data: {
            messageId: "cm-2",
            content: "Running tests now",
            reasoningText: "HIDDEN_COPILOT_REASON",
            encryptedContent: "HIDDEN_ENC",
            toolRequests: [{ toolCallId: "ct-1", name: "powershell" }],
          },
        },
        {
          type: "tool.execution_start",
          data: {
            toolCallId: "ct-1",
            toolName: "powershell",
            shellToolInfo: { command: "node check.cjs" },
          },
        },
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: "ct-1",
            success: false,
            shellExecution: { exitCode: 1, output: "AssertionError" },
          },
        },
        { type: "assistant.turn_end", data: { turnId: "t1" } },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    );
    process.env.COPILOT_HOME = join(dir, "copilot-home");

    const cur = loadDiscoveredSession("cursor", "cur-1", src);
    assert(JSON.stringify(cur).includes("HB-CUR-101"));
    assert(!JSON.stringify(cur).includes("HIDDEN_CURSOR_SYSTEM"));
    assert(!JSON.stringify(cur).includes("secretvalue"));
    assert.equal(cur.terminalHistory[0].exitCode, 1);

    const gem = loadDiscoveredSession("gemini", "gem-1", src);
    assert(JSON.stringify(gem).includes("HB-GEM-202"));
    assert(JSON.stringify(gem).includes("Visible Gemini reply"));
    assert(!JSON.stringify(gem).includes("HIDDEN_GEMINI_THOUGHT"));
    assert(!JSON.stringify(gem).includes("HIDDEN_PART"));
    assert.equal(gem.toolCalls.length, 1);

    const cop = loadDiscoveredSession("copilot-cli", "cop-1", src);
    assert(JSON.stringify(cop).includes("HB-COP-303"));
    assert(!JSON.stringify(cop).includes("HIDDEN_COPILOT_SYS"));
    assert(!JSON.stringify(cop).includes("HIDDEN_COPILOT_INST"));
    assert(!JSON.stringify(cop).includes("HIDDEN_COPILOT_REASON"));
    assert(!JSON.stringify(cop).includes("HIDDEN_ENC"));
    assert.equal(cop.terminalHistory[0].exitCode, 1);
    assert.equal(cop.status, "completed");

    // Reversible hook merge for cursor, gemini, and copilot-cli.
    mkdirSync(join(src, ".gemini"), { recursive: true });
    put(
      ".gemini/settings.json",
      JSON.stringify({ general: { vimMode: true } }, null, 2),
    );
    run(src, [
      "init",
      "--hooks",
      "cursor,gemini,copilot-cli",
      "--merge",
      "--yes",
    ]);
    assert(existsSync(join(src, ".cursor/hooks.json")));
    assert(existsSync(join(src, ".github/hooks/harnessbaton-cli.json")));
    const gemCfg = JSON.parse(
      readFileSync(join(src, ".gemini/settings.json"), "utf8"),
    );
    assert.equal(gemCfg.general.vimMode, true);
    assert(gemCfg.hooks.BeforeAgent.length === 1);
    run(src, ["uninstall", "--yes"]);
    assert(!existsSync(join(src, ".cursor/hooks.json")));
    assert(!existsSync(join(src, ".github/hooks/harnessbaton-cli.json")));
    const gemAfter = JSON.parse(
      readFileSync(join(src, ".gemini/settings.json"), "utf8"),
    );
    assert.deepEqual(gemAfter, { general: { vimMode: true } });
  } finally {
    if (prevCursor === undefined) delete process.env.CURSOR_HOME;
    else process.env.CURSOR_HOME = prevCursor;
    if (prevGemini === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = prevGemini;
    if (prevCopilot === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = prevCopilot;
    clean();
  }
});
