(() => {
  // Theme toggle
  const root = document.documentElement;
  const savedTheme = localStorage.getItem("hb-theme");
  if (savedTheme === "light" || savedTheme === "dark") {
    root.setAttribute("data-theme", savedTheme);
  }
  const themeBtn = document.getElementById("theme-toggle");
  if (themeBtn) {
    const syncLabel = () => {
      themeBtn.textContent =
        root.getAttribute("data-theme") === "light" ? "Dark" : "Light";
    };
    syncLabel();
    themeBtn.addEventListener("click", () => {
      const next =
        root.getAttribute("data-theme") === "light" ? "dark" : "light";
      root.setAttribute("data-theme", next);
      localStorage.setItem("hb-theme", next);
      syncLabel();
    });
  }

  // Mobile sidebar toggle
  const menuBtn = document.getElementById("menu-toggle");
  const sidebar = document.getElementById("sidebar");
  if (menuBtn && sidebar) {
    menuBtn.addEventListener("click", () => sidebar.classList.toggle("open"));
    sidebar.querySelectorAll("a").forEach((a) =>
      a.addEventListener("click", () => sidebar.classList.remove("open")),
    );
  }

  // Copy buttons
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".copy-btn");
    if (!btn) return;
    const block = btn.closest(".code-block");
    const pre = block ? block.querySelector("pre") : null;
    if (!pre) return;
    const text = pre.innerText.trim();
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        const old = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(() => (btn.textContent = old), 1400);
      })
      .catch(() => {
        btn.textContent = "Select & Copy";
      });
  });

  // Tabs
  document.querySelectorAll("[data-tab-group]").forEach((group) => {
    const buttons = group.querySelectorAll(".tab-btn");
    const panels = group.querySelectorAll(".tab-panel");
    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-tab");
        buttons.forEach((b) => b.classList.toggle("active", b === btn));
        panels.forEach((p) =>
          p.classList.toggle("active", p.getAttribute("data-panel") === id),
        );
      });
    });
  });

  // Interactive Migration Command Builder
  const srcEl = document.getElementById("b-source");
  const dstEl = document.getElementById("b-dest");
  const osEl = document.getElementById("b-os");
  const modeEl = document.getElementById("b-mode");
  const outEl = document.getElementById("builder-output");
  const noteEl = document.getElementById("builder-note");
  const canLaunch = { codex: true, claude: true, opencode: true };

  function updateBuilder() {
    if (!srcEl || !dstEl || !osEl || !modeEl || !outEl || !noteEl) return;
    const src = srcEl.value;
    const dst = dstEl.value;
    const win = osEl.value === "win";
    const mode = modeEl.value;
    const lines = [];

    if (mode === "dry") {
      if (src !== "manual") {
        lines.push(`# Discover existing ${src} sessions in this repo (read-only)`);
        lines.push(`agent-session discover --from ${src} --project .`);
        lines.push("");
      }
      lines.push(`# Preview full migration without modifying files`);
      lines.push(`agent-session migrate --from ${src} --to ${dst} --dry-run`);
    } else if (mode === "full") {
      if (src === "antigravity" || src === "manual") {
        lines.push(`# Record latest progress manually or via hooks first`);
        lines.push(`agent-session checkpoint --prompt "Goal" --task "Pending task"`);
      } else {
        lines.push(`# Import latest ${src} session into HarnessBaton v2 + FTS5`);
        lines.push(`agent-session track --from ${src}`);
      }
      lines.push("");
      lines.push(`# Generate HANDOFF.md + CONTEXT.md and update session lineage`);
      lines.push(`agent-session switch --to ${dst} --full --yes --replace`);
    } else if (mode === "launch") {
      if (src !== "antigravity" && src !== "manual") {
        lines.push(`agent-session track --from ${src}`);
      }
      if (canLaunch[dst]) {
        lines.push(`agent-session switch --to ${dst} --full --launch --yes --replace`);
      } else {
        lines.push(`# ${dst} uses manual IDE startup (no CLI auto-launch)`);
        lines.push(`agent-session switch --to ${dst} --full --yes --replace`);
        lines.push(
          dst === "antigravity"
            ? `# Open folder in Antigravity IDE and reference HANDOFF.md + CONTEXT.md`
            : `# Open folder in VS Code Copilot Chat and attach HANDOFF.md + CONTEXT.md`,
        );
      }
    } else if (mode === "encrypt") {
      lines.push(
        win
          ? `$env:HB_PASS = "replace-with-strong-passphrase"`
          : `export HB_PASS="replace-with-strong-passphrase"`,
      );
      lines.push(
        `agent-session export --full --encrypt --passphrase-env HB_PASS --output ${win ? "..\\session.enc.zip" : "../session.enc.zip"}`,
      );
      lines.push("");
      lines.push(`# On destination clean checkout at the same Git commit:`);
      lines.push(`agent-session init --yes`);
      lines.push(
        `agent-session import ${win ? "..\\session.enc.zip" : "../session.enc.zip"} --passphrase-env HB_PASS`,
      );
      lines.push(`agent-session restore --full --dry-run`);
      lines.push(`agent-session restore --full --apply --yes`);
    } else if (mode === "worktree") {
      const wt = win ? "..\\recovered" : "../recovered";
      lines.push(`# Preserve unrelated edits in your current checkout`);
      lines.push(`agent-session restore --full --worktree ${wt} --dry-run`);
      lines.push(`agent-session restore --full --worktree ${wt} --apply --yes`);
    }

    outEl.textContent = lines.join("\n");
    const sameOpenCode = src === "opencode" && dst === "opencode";
    noteEl.textContent = sameOpenCode
      ? "Strategy A available for same-harness OpenCode JSON exports via `opencode session import`. Cross-provider always uses Strategy C."
      : `Strategy C — Full context + MCP continuation. Native cross-provider UI history is honestly reported as unsupported; full redacted transcript stays searchable via SQLite FTS5 & MCP (${canLaunch[dst] ? "CLI --launch supported" : "open IDE manually"}).`;
  }

  [srcEl, dstEl, osEl, modeEl].forEach((el) =>
    el?.addEventListener("change", updateBuilder),
  );
  updateBuilder();

  // Compatibility matrix (all 56 directional pairs across 8 harnesses)
  const harnesses = [
    "codex",
    "claude",
    "antigravity",
    "copilot",
    "opencode",
    "cursor",
    "gemini",
    "copilot-cli",
  ];
  const liveStatus = {
    "codex->claude": ["Partially supported", "amber", "Discovery + CONTEXT/HANDOFF ok; claude -p timed out on custom model"],
    "codex->antigravity": ["MCP-assisted ready", "blue", "Context bundle verified; IDE UI not automated"],
    "codex->opencode": ["Partially supported", "amber", "CLI list exit 0; no live turn run"],
    "codex->copilot": ["Partially supported", "amber", "Discovery verified; VS Code UI not automated"],
    "claude->codex": ["Partially supported", "amber", "Discovery + exec JSON capture ok; approval policy blocked turn"],
    "claude->antigravity": ["MCP-assisted ready", "blue", "Context bundle verified; IDE UI not automated"],
    "claude->opencode": ["Partially supported", "amber", "CLI list exit 0; no live turn run"],
    "claude->copilot": ["Partially supported", "amber", "Discovery verified; VS Code UI not automated"],
    "antigravity->codex": ["Partially supported", "amber", "exec JSON capture ok; approval policy blocked turn"],
    "antigravity->claude": ["Blocked (live endpoint)", "rose", "claude -p timed out at 45s on custom nvidia-nim model"],
    "antigravity->opencode": ["Untested live turn", "amber", "CLI list exit 0"],
    "antigravity->copilot": ["Untested live UI", "amber", "Fixture & context bundle verified"],
    "opencode->codex": ["Partially supported", "amber", "exec JSON capture ok"],
    "opencode->claude": ["Blocked (live endpoint)", "rose", "claude -p timed out on custom model"],
    "opencode->antigravity": ["Untested live UI", "amber", "Fixture & context bundle verified"],
    "opencode->copilot": ["Untested live UI", "amber", "Fixture & context bundle verified"],
    "copilot->codex": ["Partially supported", "amber", "Copilot discovery + Codex capture verified"],
    "copilot->claude": ["Blocked (live endpoint)", "rose", "claude -p timed out on custom model"],
    "copilot->antigravity": ["Untested live UI", "amber", "Fixture & context bundle verified"],
    "copilot->opencode": ["Untested live turn", "amber", "CLI list exit 0"],
  };

  const matrixBody = document.getElementById("matrix-body");
  const mFrom = document.getElementById("m-from");
  const mTo = document.getElementById("m-to");

  function renderMatrix() {
    if (!matrixBody) return;
    const f = mFrom?.value || "";
    const t = mTo?.value || "";
    const rows = [];
    for (const from of harnesses) {
      if (f && from !== f) continue;
      for (const to of harnesses) {
        if (t && to !== t) continue;
        if (from === to) continue;
        const [label, cls, note] = liveStatus[`${from}->${to}`] || [
          from === "copilot-cli" || to === "copilot-cli"
            ? "Discovery / Fixture verified"
            : "Fixture verified",
          "blue",
          from === "copilot-cli" || to === "copilot-cli"
            ? "Local ~/.copilot/session-state events.jsonl read-only discovery verified; CLI turn not automated"
            : "Not installed locally; automated fixture + hook merge + allowlist tests pass",
        ];
        rows.push(`
          <tr>
            <td><code>${from}</code></td>
            <td><code>${to}</code></td>
            <td><span class="badge badge-blue">Strategy C</span></td>
            <td>No (honest)</td>
            <td><span class="badge badge-green">Verified</span></td>
            <td><span class="badge badge-${cls}">${label}</span><div style="color:var(--muted);font-size:0.78rem;margin-top:3px">${note}</div></td>
          </tr>`);
      }
    }
    matrixBody.innerHTML = rows.join("");
  }

  mFrom?.addEventListener("change", renderMatrix);
  mTo?.addEventListener("change", renderMatrix);
  renderMatrix();

  // Global search filter (commands, MCP tools, sections via '/')
  const search = document.getElementById("global-search");
  if (search) {
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && document.activeElement !== search) {
        e.preventDefault();
        search.focus();
      }
    });
    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      document.querySelectorAll("tbody tr[data-searchable]").forEach((tr) => {
        tr.classList.toggle(
          "hidden-by-search",
          !!q && !tr.innerText.toLowerCase().includes(q),
        );
      });
    });
  }

  // Active TOC highlighting
  const links = [...document.querySelectorAll(".sidebar a[href^='#']")];
  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((e) => e.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (!visible) return;
      const id = visible.target.id;
      links.forEach((a) =>
        a.classList.toggle("active", a.getAttribute("href") === "#" + id),
      );
    },
    { rootMargin: "-70px 0px -70% 0px", threshold: 0 },
  );
  document
    .querySelectorAll("main section[id]")
    .forEach((sec) => observer.observe(sec));
})();
