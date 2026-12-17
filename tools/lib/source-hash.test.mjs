import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { changeKey } from "./change-key.mjs";
import { branchFiles, hashEntries } from "./source-hash.mjs";

const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("branchFiles and the change key over them", () => {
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
  const write = (path, content) => writeFileSync(join(root, path), content);

  /**
   * origin/main holds `docs/architecture.md` (8 lines) and `a.txt`; the ticket branch changes the
   * last line of the doc, as #172's branch changed `docs/architecture.md`.
   */
  function branchRepo() {
    root = mkdtempSync(join(tmpdir(), "aletha-branch-hash-"));
    tempDirs.push(root);
    initScratchGit({ cwd: root, env, quiet: true, branch: "main" });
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
    const before = changeKey(root);
    mergeMain("unrelated.txt", "x\n");
    expect(changeKey(root)).toBe(before);
  });

  it("counts uncommitted and untracked changes", () => {
    branchRepo();
    const committed = changeKey(root);
    write("a.txt", "edited\n");
    const uncommitted = changeKey(root);
    expect(uncommitted).not.toBe(committed);
    write("new.txt", "new\n");
    expect(changeKey(root)).not.toBe(uncommitted);
  });

  it("excludes .aletha/evidence/, written or committed", () => {
    branchRepo();
    const before = changeKey(root);
    mkdirSync(join(root, ".aletha/evidence/1"), { recursive: true });
    write(".aletha/evidence/1/P1.txt", "transcript\n");
    expect(changeKey(root)).toBe(before);
    git("add", "-A");
    git("commit", "-q", "-m", "evidence");
    expect(changeKey(root)).toBe(before);
  });

  it("excludes .delos/receipts/, written or committed, and counts the rest of .delos/", () => {
    branchRepo();
    const before = changeKey(root);
    mkdirSync(join(root, ".delos/receipts"), { recursive: true });
    write(".delos/receipts/1.json", "{}\n");
    expect(changeKey(root)).toBe(before);
    git("add", "-A");
    git("commit", "-q", "-m", "receipt");
    expect(changeKey(root)).toBe(before);
    mkdirSync(join(root, ".delos/keys/local"), { recursive: true });
    write(".delos/keys/local/a.pub", "key\n");
    expect(changeKey(root)).not.toBe(before);
  });

  it("lists paths literally: a quoted name, a symlink and a removed path", () => {
    branchRepo();
    write('"q"', "quoted\n");
    symlinkSync("../target", join(root, "link"));
    rmSync(join(root, "a.txt"));
    expect(branchFiles(root)).toEqual(['"q"', "a.txt", DOC, "link"]);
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
