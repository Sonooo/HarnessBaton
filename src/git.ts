import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import {
  ensure,
  safe,
  publicBytes,
  redact,
  type Snapshot,
  type Files,
} from "./model.js";
export function git(
  root: string,
  args: string[],
  input?: Buffer,
  env: NodeJS.ProcessEnv = {},
) {
  ensure(
    !process.env.GIT_DIR &&
      !process.env.GIT_WORK_TREE &&
      !process.env.GIT_INDEX_FILE &&
      !process.env.GIT_OBJECT_DIRECTORY,
    "Unset Git workspace overrides",
  );
  const r = spawnSync(
    "git",
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=" + process.execPath,
      "--literal-pathspecs",
      ...args,
    ],
    {
      cwd: root,
      input,
      env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: "0" },
      maxBuffer: 20 * 1024 * 1024,
      timeout: 30000,
    },
  );
  ensure(
    r.status === 0,
    "Git " +
      args[0] +
      " failed. Check repository, revision, file size and patch conflicts.",
  );
  return r.stdout;
}
export const rootOf = () =>
  realpathSync(
    git(process.cwd(), ["rev-parse", "--show-toplevel"]).toString().trimEnd(),
  );
const head = (root: string) =>
  git(root, ["rev-parse", "--verify", "HEAD"]).toString().trim();
const paths = (b: Buffer) => b.toString().split("\0").filter(Boolean);
export function status(root: string) {
  return {
    base: head(root),
    dirty: git(root, ["status", "--porcelain=v1", "-z", "-uall"]).length > 0,
    indexLock: !!lstatSync(
      resolve(
        root,
        git(root, ["rev-parse", "--git-path", "index.lock"]).toString().trim(),
      ),
      { throwIfNoEntry: false },
    ),
  };
}
export function regular(root: string, p: string, absent = false) {
  let f = root;
  for (const x of safe(p).split("/")) {
    f = join(f, x);
    const s = lstatSync(f, { throwIfNoEntry: false });
    if (s)
      ensure(
        f === join(root, p)
          ? !absent && s.isFile() && s.size <= 8388608
          : s.isDirectory() && !s.isSymbolicLink(),
        "Path collision, symlink or oversized file",
      );
  }
  return f;
}
export function snapshot(
  root: string,
  include: string[],
  binary: boolean,
): Snapshot {
  const base = head(root),
    branch = redact(git(root, ["branch", "--show-current"]).toString().trim());
  ensure(!git(root, ["ls-files", "-u"]).length, "Unmerged files");
  const files: Files = {};
  for (const p of include) {
    const f = regular(root, p);
    ensure(
      paths(
        git(root, [
          "ls-files",
          "--others",
          "--exclude-standard",
          "-z",
          "--",
          p,
        ]),
      )[0] === p,
      "Select a nonignored untracked file",
    );
    const b = readFileSync(f);
    publicBytes(b, binary);
    files["artifacts/" + p] = b;
  }
  function diff(stage: boolean) {
    const args = [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--no-color",
      "--ignore-submodules=none",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      ...(stage ? ["--cached", base] : []),
    ];
    const names = paths(git(root, [...args, "--name-only", "-z"])).map(safe);
    const b = git(root, [...args, "--binary", "--full-index"]);
    if (binary && b.includes("GIT binary patch"))
      for (const p of names) {
        if (git(root, ["ls-tree", "-z", base, "--", p]).length)
          publicBytes(git(root, ["cat-file", "blob", base + ":" + p]), true);
        if (git(root, ["ls-files", "--", p]).length)
          publicBytes(git(root, ["cat-file", "blob", ":" + p]), true);
        const file = regular(root, p);
        if (lstatSync(file, { throwIfNoEntry: false }))
          publicBytes(readFileSync(file), true);
      }
    ensure(
      binary || !b.includes("GIT binary patch"),
      "Review binary changes and pass --binary",
    );
    publicBytes(b);
    files[stage ? "staged.patch" : "unstaged.patch"] = b;
    return names;
  }
  const staged = diff(true),
    unstaged = diff(false);
  const instructions: string[] = [];
  for (const p of ["AGENTS.md", "CLAUDE.md"]) {
    if (
      git(root, ["ls-files", "--", p]).length &&
      lstatSync(join(root, p), { throwIfNoEntry: false })
    ) {
      const b = readFileSync(regular(root, p));
      publicBytes(b);
      files["artifacts/instructions/" + p] = b;
      instructions.push(p);
    }
  }
  ensure(
    head(root) === base && !status(root).indexLock,
    "HEAD changed or index locked during checkpoint",
  );
  const snap = {
    state: { base, branch, staged, unstaged, untracked: include, instructions },
    files,
  };
  validate(snap);
  return snap;
}
export function validate({ state: s, files: f }: Snapshot) {
  const names = [...s.staged, ...s.unstaged, ...s.untracked, ...s.instructions];
  names.forEach(safe);
  ensure(
    s.instructions.every((p) => ["AGENTS.md", "CLAUDE.md"].includes(p)) &&
      !s.untracked.some((p) => p.startsWith("instructions/")),
    "Reserved artifact path",
  );
  const all = new Set([...s.staged, ...s.unstaged, ...s.untracked]);
  ensure(
    new Set([...all].map((p) => p.toLowerCase())).size === all.size &&
      !s.untracked.some((p) => s.staged.includes(p) || s.unstaged.includes(p)),
    "Ambiguous paths",
  );
  ensure(
    all.size <= 512 &&
      [...all].every(
        (p) =>
          !p
            .split("/")
            .some((_, i, a) => i > 0 && all.has(a.slice(0, i).join("/"))),
      ),
    "Conflicting workspace paths",
  );
  const expected = [
    "staged.patch",
    "unstaged.patch",
    ...s.untracked.map((p) => "artifacts/" + p),
    ...s.instructions.map((p) => "artifacts/instructions/" + p),
  ];
  ensure(
    expected.length === Object.keys(f).length &&
      expected.every((p) => Object.hasOwn(f, p)),
    "Unexpected workspace entries",
  );
  for (const k of ["staged", "unstaged"] as const) {
    const b = f[k + ".patch"];
    publicBytes(b);
    const str = b.toString();
    const headers = str.split("\n").filter((l) => l.startsWith("diff --git "));
    ensure(
      headers.length === s[k].length &&
        headers.every(
          (l, i) => l === "diff --git a/" + s[k][i] + " b/" + s[k][i],
        ) &&
        (!b.length || str.startsWith("diff --git ")),
      "Patch paths mismatch",
    );
    ensure(
      !/^(?:rename |copy |.*mode (?:120000|160000)|Binary files |GIT binary patch\n(?:literal|delta) \d{8,})/m.test(
        str,
      ),
      "Unsupported patch type",
    );
    ensure(
      !/^(?:old mode|new mode|new file mode|deleted file mode) (?!100(?:644|755)$)/m.test(
        str,
      ),
      "Unsafe file mode",
    );
  }
}
export function recover(
  root: string,
  snap: Snapshot,
  apply: boolean,
  worktree?: string,
) {
  validate(snap);
  const { state: s, files: f } = snap;
  const dest = worktree ? resolve(worktree) : root;
  if (worktree)
    ensure(
      !dest.startsWith(root + (process.platform === "win32" ? "\\" : "/")) &&
        !lstatSync(dest, { throwIfNoEntry: false }),
      "Worktree destination exists",
    );
  else {
    const st = status(root);
    ensure(
      st.base === s.base && !st.dirty && !st.indexLock,
      "Require clean, unlocked checkout at matching base",
    );
    ensure(
      !git(root, ["ls-files", "-v"])
        .toString()
        .split("\n")
        .some((l) => /^[a-zS] /.test(l)),
      "Hidden index changes unsupported",
    );
    for (const p of new Set([...s.staged, ...s.unstaged, ...s.untracked])) {
      const tracked = git(root, ["ls-files", "--", p]).length > 0;
      regular(root, p, !tracked || s.untracked.includes(p));
    }
  }
  const temp = mkdtempSync(join(tmpdir(), "baton-"));
  try {
    const obj = join(temp, "objects");
    mkdirSync(obj);
    const env = {
      GIT_INDEX_FILE: join(temp, "index"),
      GIT_OBJECT_DIRECTORY: obj,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: resolve(
        root,
        git(root, ["rev-parse", "--git-path", "objects"]).toString().trim(),
      ),
    };
    git(root, ["read-tree", s.base], undefined, env);
    for (const k of ["staged", "unstaged"] as const) {
      const patch = f[k + ".patch"];
      if (!patch.length) continue;
      const names = paths(
        git(root, ["apply", "--numstat", "-z"], patch, env),
      ).map((x) => x.split("\t").at(-1));
      ensure(
        JSON.stringify(names) === JSON.stringify(s[k]),
        "Patch file list mismatch",
      );
      git(root, ["apply", "--cached", "--whitespace=nowarn"], patch, env);
    }
    for (const p of s.untracked)
      ensure(
        !git(root, ["ls-files", "--", p], undefined, env).length,
        "Artifact conflicts with index",
      );
    if (!apply) return;
    if (worktree) {
      git(root, ["worktree", "add", "--detach", dest, s.base]);
      return recover(dest, snap, true);
    }
    const current = status(root);
    ensure(
      !current.dirty && !current.indexLock && current.base === s.base,
      "Concurrent edit detected",
    );
    if (f["staged.patch"].length)
      git(root, ["apply", "--index", "--whitespace=nowarn"], f["staged.patch"]);
    if (f["unstaged.patch"].length)
      git(root, ["apply", "--whitespace=nowarn"], f["unstaged.patch"]);
    for (const p of s.untracked) {
      const file = regular(root, p, true);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, f["artifacts/" + p], { flag: "wx", mode: 0o600 });
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
