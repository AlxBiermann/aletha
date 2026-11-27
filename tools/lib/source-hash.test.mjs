import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { branchKeys } from "./change-key.mjs";
import { run } from "./sh.mjs";
import { branchHash, hashEntries, sourceHash } from "./source-hash.mjs";

const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRepo() {
  const root = mkdtempSync(join(tmpdir(), "aletha-hash-"));
  tempDirs.push(root);
  expect(run("git", ["init", "-q"], { cwd: root }).code).toBe(0);
  writeFileSync(join(root, ".gitignore"), "ignored/\n");
  writeFileSync(join(root, "a.txt"), "a\n");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/b.txt"), "b\n");
  return root;
}

describe("sourceHash", () => {
  it("is a stable sha256 over tracked and untracked files", () => {
    const root = tempRepo();
    const first = sourceHash(root);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(sourceHash(root)).toBe(first);
    expect(run("git", ["add", "-A"], { cwd: root }).code).toBe(0);
    expect(sourceHash(root)).toBe(first);
  });

  it("changes when a source file changes", () => {
    const root = tempRepo();
    const before = sourceHash(root);
    writeFileSync(join(root, "src/b.txt"), "changed\n");
    expect(sourceHash(root)).not.toBe(before);
  });

  it("ignores evidence, ignored files, and deleted tracked files", () => {
    const root = tempRepo();
    const before = sourceHash(root);
    mkdirSync(join(root, ".aletha/evidence/7"), { recursive: true });
    writeFileSync(join(root, ".aletha/evidence/7/P1.txt"), "transcript\n");
    mkdirSync(join(root, "ignored"));
    writeFileSync(join(root, "ignored/x.txt"), "x\n");
    expect(sourceHash(root)).toBe(before);

    writeFileSync(join(root, "gone.txt"), "soon gone\n");
    expect(run("git", ["add", "gone.txt"], { cwd: root }).code).toBe(0);
    rmSync(join(root, "gone.txt"));
    expect(sourceHash(root)).toBe(before);
  });

  it("hashes a symlink by its target", () => {
    const root = tempRepo();
    symlinkSync("src", join(root, "link"));
    const withLink = sourceHash(root);
    rmSync(join(root, "link"));
    symlinkSync("a.txt", join(root, "link"));
    expect(sourceHash(root)).not.toBe(withLink);
  });

  it("hashes a quoted path as itself, not as the file its unquoted name names", () => {
    const root = tempRepo();
    writeFileSync(join(root, "a"), "a\n");
    writeFileSync(join(root, '"a"'), "quoted\n");
    const before = sourceHash(root);
    writeFileSync(join(root, '"a"'), "quoted, edited\n");
    const edited = sourceHash(root);
    expect(edited).not.toBe(before);
    writeFileSync(join(root, "a"), "a, edited\n");
    expect(sourceHash(root)).not.toBe(edited);
  });

  it("hashes a submodule gitlink by its commit, checked out or not", () => {
    const root = tempRepo();
    const git = (cwd, ...args) => {
      const result = run("git", args, { cwd });
      expect(result.code, result.out).toBe(0);
      return result.stdout.trim();
    };
    const commit = (cwd, message) =>
      git(cwd, ...IDENTITY, "commit", "-q", "--allow-empty", "-m", message);
    git(root, "add", "-A");
    commit(root, "base");
    const first = git(root, "rev-parse", "HEAD");
    commit(root, "second");
    const second = git(root, "rev-parse", "HEAD");
    const withoutSub = sourceHash(root);

    mkdirSync(join(root, "sub"));
    git(root, "update-index", "--add", "--cacheinfo", `160000,${first},sub`);
    const atFirst = sourceHash(root);
    expect(atFirst).not.toBe(withoutSub);
    git(root, "update-index", "--cacheinfo", `160000,${second},sub`);
    expect(sourceHash(root)).not.toBe(atFirst);

    // Checked out: the submodule's HEAD, not the index's gitlink.
    git(join(root, "sub"), "init", "-q");
    commit(join(root, "sub"), "inner");
    const inner = git(join(root, "sub"), "rev-parse", "HEAD");
    const checkedOut = sourceHash(root);
    git(root, "update-index", "--cacheinfo", `160000,${inner},sub`);
    expect(sourceHash(root)).toBe(checkedOut);
    commit(join(root, "sub"), "inner, moved");
    expect(sourceHash(root)).not.toBe(checkedOut);
  });

  // Root ignores directory permissions, so git would not warn there.
  it.skipIf(process.getuid?.() === 0)("is the same when git warns on stderr", () => {
    const root = tempRepo();
    const before = sourceHash(root);
    const xdg = mkdtempSync(join(tmpdir(), "aletha-xdg-"));
    tempDirs.push(xdg);
    const saved = process.env.XDG_CONFIG_HOME;
    try {
      mkdirSync(join(xdg, "git"), { mode: 0o000 });
      process.env.XDG_CONFIG_HOME = xdg;
      const probe = run("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root });
      expect(probe.stderr).toMatch(/^warning: unable to access/);
      expect(sourceHash(root)).toBe(before);
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
      chmodSync(join(xdg, "git"), 0o755);
    }
  });
});

describe("branchHash", () => {
  // No inherited GIT_* variable may point git at another repository or identity.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  );
  const LINES = ["1", "2", "3", "4", "5", "6", "7", "8"];
  const text = (lines) => `${lines.join("\n")}\n`;
  const DOC = "docs/architecture.md";
  let root;

  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: root,
      env,
      encoding: "utf8",
    });
  const blob = (content) =>
    execFileSync("git", ["hash-object", "--stdin"], {
      input: content,
      env,
      encoding: "utf8",
    }).trim();
  const write = (path, content) => writeFileSync(join(root, path), content);

  /**
   * origin/main holds `docs/architecture.md` (8 lines) and `a.txt`; the ticket branch changes the
   * last line of the doc, as #172's branch changed `docs/architecture.md`.
   */
  function branchRepo() {
    root = mkdtempSync(join(tmpdir(), "aletha-branch-hash-"));
    tempDirs.push(root);
    git("init", "-q", "-b", "main");
    mkdirSync(join(root, "docs"));
    write(DOC, text(LINES));
    write("a.txt", "a\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-q", "-c", "agent/1-probe");
    write(DOC, text([...LINES.slice(0, 7), "branch"]));
    git("commit", "-q", "-am", "branch changes the doc");
  }

  /** `main` gets a commit that writes `path`; origin/main moves to it and the branch merges it. */
  function mergeMain(path, content) {
    git("switch", "-q", "-c", "probe-main", "refs/remotes/origin/main");
    write(path, content);
    git("add", path);
    git("commit", "-q", "-m", `main changes ${path}`);
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-q", "-");
    git("branch", "-q", "-D", "probe-main");
    git("merge", "-q", "--no-edit", "refs/remotes/origin/main");
  }

  it("is unchanged after merging a base commit that adds an unrelated file", () => {
    branchRepo();
    const before = branchHash(root);
    mergeMain("unrelated.txt", "x\n");
    expect(branchHash(root)).toBe(before);
  });

  it("changes after merging a base commit that changes a file the branch changes (#172)", () => {
    branchRepo();
    const before = branchHash(root);
    mergeMain(DOC, text(["main", ...LINES.slice(1)]));
    expect(git("show", `HEAD:${DOC}`)).toBe(text(["main", ...LINES.slice(1, 7), "branch"]));
    expect(branchHash(root)).not.toBe(before);
  });

  it("counts uncommitted and untracked changes", () => {
    branchRepo();
    const committed = branchHash(root);
    write("a.txt", "edited\n");
    const uncommitted = branchHash(root);
    expect(uncommitted).not.toBe(committed);
    write("new.txt", "new\n");
    expect(branchHash(root)).not.toBe(uncommitted);
  });

  it("excludes .aletha/evidence/, written or committed", () => {
    branchRepo();
    const before = branchHash(root);
    mkdirSync(join(root, ".aletha/evidence/1"), { recursive: true });
    write(".aletha/evidence/1/P1.txt", "transcript\n");
    expect(branchHash(root)).toBe(before);
    git("add", "-A");
    git("commit", "-q", "-m", "evidence");
    expect(branchHash(root)).toBe(before);
  });

  it("hashes paths literally, a symlink by its target and a removed path as deleted", () => {
    branchRepo();
    write('"q"', "quoted\n");
    symlinkSync("../target", join(root, "link"));
    rmSync(join(root, "a.txt"));
    expect(branchHash(root)).toBe(
      hashEntries([
        { path: DOC, oid: blob(text([...LINES.slice(0, 7), "branch"])) },
        { path: '"q"', oid: blob("quoted\n") },
        { path: "link", oid: blob("../target") },
        { path: "a.txt", oid: "deleted" },
      ]),
    );
  });

  it("marks a path under a file and a path that is now a directory as deleted", () => {
    branchRepo();
    rmSync(join(root, "docs"), { recursive: true });
    write("docs", "now a file\n");
    rmSync(join(root, "a.txt"));
    mkdirSync(join(root, "a.txt"));
    expect(branchHash(root)).toBe(
      hashEntries([
        { path: DOC, oid: "deleted" },
        { path: "docs", oid: blob("now a file\n") },
        { path: "a.txt", oid: "deleted" },
      ]),
    );
  });

  // A judge without `tools/lib/change-key.mjs` compares records with this content key: the value
  // must stay the sha256 over `path\0blob-oid\n` of the branch's files, pinned here independently
  // of the code. `branchKeys` accepts it and, while origin/main lacks that module, records it.
  it("is the content key of branchKeys, which a record holds while the judge lacks the change key", () => {
    branchRepo();
    write("new.txt", "new\n");
    const lines = (entries) => entries.map(([path, oid]) => `${path}\0${oid}\n`).join("");
    const sha = (s) => createHash("sha256").update(s).digest("hex");
    const branchDoc = blob(text([...LINES.slice(0, 7), "branch"]));
    const expected = sha(
      lines([
        [DOC, branchDoc],
        ["new.txt", blob("new\n")],
      ]),
    );
    expect(branchHash(root)).toBe(expected);
    expect(branchKeys(root)).toMatchObject({ content: expected, record: expected });
    mergeMain(DOC, text(["main", ...LINES.slice(1)]));
    const mergedDoc = blob(text(["main", ...LINES.slice(1, 7), "branch"]));
    expect(branchKeys(root).content).toBe(
      sha(
        lines([
          [DOC, mergedDoc],
          ["new.txt", blob("new\n")],
        ]),
      ),
    );
    expect(branchKeys(root, [DOC]).content).toBe(sha(lines([[DOC, mergedDoc]])));
  });

  it("hashEntries is independent of input order and changes with any oid", () => {
    const a = { path: "a.mjs", oid: "1" };
    const b = { path: "b.mjs", oid: "deleted" };
    expect(hashEntries([a, b])).toBe(hashEntries([b, a]));
    expect(hashEntries([a, b])).not.toBe(hashEntries([a, { ...b, oid: "2" }]));
    expect(hashEntries([b, a])).toBe(
      createHash("sha256").update("a.mjs\u00001\nb.mjs\u0000deleted\n").digest("hex"),
    );
  });
});
