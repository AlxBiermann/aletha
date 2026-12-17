// The change key (#263) with real git in temp repos: `main` is a real branch whose tip is also
// `refs/remotes/origin/main`, the ticket branch `agent/1-probe` merges it like `ship` does. Git reads
// no global or system config and no inherited GIT_* variable.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureScratchGit, initScratchGit } from "../../fixtures/git/scratch.ts";
import {
  changeKey,
  fileEntry,
  hunkText,
  isBinary,
  mergeKeepsKey,
  trialMerge,
} from "./change-key.mjs";

const ORIGIN_MAIN = "refs/remotes/origin/main";
const DOC = "docs/architecture.md";
const lines = (n, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`);
const text = (rows) => `${rows.join("\n")}\n`;

let root;
const dirs = [];

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(GIT|GH|ALETHA)_/.test(key)) vi.stubEnv(key, undefined);
  }
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  for (const role of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${role}_NAME`, "probe");
    vi.stubEnv(`GIT_${role}_EMAIL`, "probe@example.invalid");
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const write = (path, content) => writeFileSync(join(root, path), content);
const read = (path) => readFileSync(join(root, path), "utf8");
const key = () => changeKey(root);

/** A repo whose `main` holds `files` (path → content), on the ticket branch, nothing changed yet. */
function repo(files) {
  root = mkdtempSync(join(tmpdir(), "aletha-change-key-"));
  dirs.push(root);
  initScratchGit({ cwd: root, env: process.env, quiet: true, branch: "main" });
  mkdirSync(join(root, "docs"));
  for (const [path, content] of Object.entries(files)) write(path, content);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("update-ref", ORIGIN_MAIN, "main");
  git("switch", "-q", "-c", "agent/1-probe");
}

/** Commits on the branch: `edit()` writes the working tree first. */
function commit(message, edit = () => {}) {
  edit();
  git("add", "-A");
  git("commit", "-q", "-m", message);
}

/** `main` gets a commit made by `edit()`; origin/main moves to it; the branch does not merge yet. */
function moveMain(edit) {
  git("switch", "-q", "main");
  commit("main moves", edit);
  git("update-ref", ORIGIN_MAIN, "main");
  git("switch", "-q", "agent/1-probe");
}

/** Merges origin/main into the branch; returns whether git merged it without a conflict. */
function mergeMain() {
  return spawnSync("git", ["merge", "-q", "--no-edit", ORIGIN_MAIN], { cwd: root }).status === 0;
}

/** Inserts `rows` after line `after` (1-based) of `path`. */
function insert(path, after, rows) {
  const all = read(path).split("\n");
  all.splice(after, 0, ...rows);
  write(path, all.join("\n"));
}

/** Replaces line `at` (1-based) of `path` with `row`. */
function replace(path, at, row) {
  const all = read(path).split("\n");
  all[at - 1] = row;
  write(path, all.join("\n"));
}

describe("branch change key", () => {
  it("is unchanged after merging a main paragraph far from the branch's hunk in the same file", () => {
    repo({ [DOC]: text(lines(30)) });
    commit("branch", () => replace(DOC, 20, "branch's line 20"));
    const before = key();
    moveMain(() => insert(DOC, 2, ["", "A new paragraph from main.", ""]));
    expect(mergeMain()).toBe(true);
    expect(key()).toBe(before);
  });

  it("is unchanged after main adds a table row with four unchanged lines between it and the branch's row", () => {
    repo({ [DOC]: text(lines(12, "| row")) });
    commit("branch", () => insert(DOC, 9, ["| branch row"]));
    const before = key();
    moveMain(() => insert(DOC, 5, ["| main row"]));
    expect(mergeMain()).toBe(true);
    expect(read(DOC).split("\n").slice(5, 11)).toEqual([
      "| main row",
      "| row 6",
      "| row 7",
      "| row 8",
      "| row 9",
      "| branch row",
    ]);
    expect(key()).toBe(before);
  });

  it("changes after main edits a line with two unchanged lines between it and the branch's hunk", () => {
    repo({ [DOC]: text(lines(12, "| row")) });
    commit("branch", () => insert(DOC, 9, ["| branch row"]));
    const before = key();
    moveMain(() => replace(DOC, 7, "| row 7, edited on main"));
    expect(mergeMain()).toBe(true);
    expect(key()).not.toBe(before);
  });

  it("changes after a merge resolved by hand", () => {
    repo({ [DOC]: text(lines(10)) });
    commit("branch", () => replace(DOC, 5, "branch's line 5"));
    const before = key();
    moveMain(() => replace(DOC, 5, "main's line 5"));
    expect(mergeMain()).toBe(false);
    commit("resolved", () => replace(DOC, 5, "branch's and main's line 5"));
    expect(key()).not.toBe(before);
  });

  it("changes when the branch edits its file again, also by whitespace only", () => {
    repo({ [DOC]: text(lines(10)) });
    commit("branch", () => replace(DOC, 5, "branch's line 5"));
    const first = key();
    replace(DOC, 6, "branch's line 6");
    const second = key();
    expect(second).not.toBe(first);
    replace(DOC, 6, "branch's line 6 ");
    expect(key()).not.toBe(second);
  });

  // The review's blocker: a reviewed edit moved to another place with the same lines around it.
  it("changes when the branch moves its edit to another place with the same lines around it", () => {
    const body = ["  const doc = load(id);", "  audit(doc);", "  log(id);"];
    const fn = (name) => [`function ${name}(id) {`, ...body, "  // checks", ...body, "}", ""];
    repo({ "a.mjs": text([...fn("deleteRepo"), ...fn("readDoc")]) });
    commit("branch: admin check in deleteRepo", () =>
      insert("a.mjs", 4, ["  if (!user.admin) return deny();"]),
    );
    const reviewed = key();
    commit("branch: move it to readDoc", () => {
      const all = read("a.mjs").split("\n");
      all.splice(4, 1);
      all.splice(14, 0, "  if (!user.admin) return deny();");
      write("a.mjs", all.join("\n"));
    });
    expect(read("a.mjs")).toContain(
      "function readDoc(id) {\n  const doc = load(id);\n  audit(doc);\n  log(id);\n  if (!user.admin)",
    );
    expect(key()).not.toBe(reviewed);
  });

  // Round 2 of the review: git output is read as UTF-8, so every invalid byte reads as U+FFFD.
  it("changes when the branch swaps one byte that is not UTF-8 for another", () => {
    const latin1 = (word) => Buffer.from(`${lines(5).join("\n")}\n${word} x\n`, "latin1");
    repo({ "menu.txt": latin1("caf\u00e9") });
    commit("branch: one invalid byte", () =>
      writeFileSync(join(root, "menu.txt"), latin1("caf\u00e8")),
    );
    const first = key();
    commit("branch: another invalid byte", () =>
      writeFileSync(join(root, "menu.txt"), latin1("caf\u00ea")),
    );
    expect(key()).not.toBe(first);
  });

  it("reads what is on disk, not what the index says", () => {
    repo({ [DOC]: text(lines(10)) });
    commit("branch", () => replace(DOC, 5, "branch's line 5"));
    const committed = key();
    git("update-index", "--assume-unchanged", DOC);
    replace(DOC, 6, "edited on disk only");
    expect(key()).not.toBe(committed);
  });

  it("changes after merging a main that deleted the file, kept by hand", () => {
    repo({ [DOC]: text(lines(10)), "b.txt": "b\n" });
    commit("branch", () => replace(DOC, 5, "branch's line 5"));
    const before = key();
    moveMain(() => rmSync(join(root, DOC)));
    expect(mergeMain()).toBe(false);
    commit("resolved: keep the doc");
    expect(read(DOC)).toContain("branch's line 5");
    expect(key()).not.toBe(before);
  });

  it("changes after merging a main edit of a file the branch deletes, far from any line it kept", () => {
    repo({ [DOC]: text(lines(30)), "b.txt": "b\n" });
    commit("branch", () => rmSync(join(root, DOC)));
    const before = key();
    moveMain(() => replace(DOC, 28, "main's line 28"));
    expect(mergeMain()).toBe(false);
    git("rm", "-q", DOC);
    commit("resolved: delete the doc");
    expect(key()).not.toBe(before);
  });

  it("covers binary files, symlinks, mode changes and untracked files", () => {
    repo({ [DOC]: text(lines(10)), "image.bin": "\0\u0001base\n", "run.sh": "echo\n" });
    const empty = key();
    write("image.bin", "\0\u0001branch\n");
    const binary = key();
    expect(binary).not.toBe(empty);
    write("image.bin", "\0\u0001branch, again\n");
    const binaryAgain = key();
    expect(binaryAgain).not.toBe(binary);
    write("added.bin", "\0added\n");
    const added = key();
    expect(added).not.toBe(binaryAgain);
    write("added.bin", "\0added, again\n");
    const addedAgain = key();
    expect(addedAgain).not.toBe(added);
    symlinkSync("docs", join(root, "link"));
    const link = key();
    expect(link).not.toBe(addedAgain);
    rmSync(join(root, "link"));
    symlinkSync("run.sh", join(root, "link"));
    const relinked = key();
    expect(relinked).not.toBe(link);
    chmodSync(join(root, "run.sh"), 0o755);
    const mode = key();
    expect(mode).not.toBe(relinked);
    write("new.txt", "untracked\n");
    const untracked = key();
    expect(untracked).not.toBe(mode);
    commit("branch commits everything");
    expect(key()).toBe(untracked);
  });

  it("keys a gitlink added without a checkout as a trial merge does: kept across a merge of main (#430)", () => {
    repo({ "other.txt": "other\n" });
    commit("branch: a gitlink, no checkout", () => {
      mkdirSync(join(root, "sub"));
      git("update-index", "--add", "--cacheinfo", `160000,${git("rev-parse", "HEAD").trim()},sub`);
    });
    const before = key();
    expect(before).not.toBe(changeKey(root, { files: [] }));
    moveMain(() => write("other.txt", "other, edited on main\n"));
    expect(mergeKeepsKey(root, ORIGIN_MAIN, [before])).toBe(true);
    expect(mergeMain()).toBe(true);
    expect(key()).toBe(before);
  });

  it("keys a checked-out gitlink by its checked-out commit, kept across a merge of main (#430)", () => {
    repo({ "other.txt": "other\n" });
    commit("branch: a checked-out submodule", () => {
      initScratchGit({ cwd: root, env: process.env, quiet: true, branch: "main", target: "sub" });
      git("-C", "sub", "commit", "-q", "--allow-empty", "-m", "sub one");
      const head = git("-C", "sub", "rev-parse", "HEAD").trim();
      git("update-index", "--add", "--cacheinfo", `160000,${head},sub`);
    });
    const before = key();
    // main moves without a checkout, so the submodule's directory never enters main's index.
    const stdin = (args, input) =>
      execFileSync("git", args, { cwd: root, input, encoding: "utf8" });
    const blob = stdin(["hash-object", "-w", "--stdin"], "other, edited on main\n").trim();
    const tree = stdin(["mktree"], `100644 blob ${blob}\tother.txt\n`).trim();
    git(
      "update-ref",
      ORIGIN_MAIN,
      git("commit-tree", tree, "-p", "main", "-m", "main moves").trim(),
    );
    expect(mergeKeepsKey(root, ORIGIN_MAIN, [before])).toBe(true);
    expect(mergeMain()).toBe(true);
    expect(key()).toBe(before);
    git("-C", "sub", "commit", "-q", "--allow-empty", "-m", "sub two");
    expect(key()).not.toBe(before);
  });

  it("is the same in a fresh clone at the merge commit, as CI checks it out, as before the merge", () => {
    repo({ [DOC]: text(lines(30)) });
    commit("branch", () => replace(DOC, 20, "branch's line 20"));
    const before = key();
    moveMain(() => replace(DOC, 3, "main's line 3"));
    expect(mergeMain()).toBe(true);
    const head = git("rev-parse", "HEAD").trim();
    const main = git("rev-parse", "main");
    const ciDir = mkdtempSync(join(tmpdir(), "aletha-change-key-ci-"));
    dirs.push(ciDir);
    git("clone", "-q", "--no-local", root, join(ciDir, "repo"));
    root = join(ciDir, "repo");
    configureScratchGit({ cwd: root, env: process.env });
    git("checkout", "-q", "--detach", head);
    expect(git("rev-parse", ORIGIN_MAIN)).toBe(main);
    expect(key()).toBe(before);
  });

  it("does not change with the repo's diff config, attributes outside the tree or GIT_DIFF_OPTS", () => {
    repo({ [DOC]: text([...lines(10), "", ...lines(10, "more")]) });
    commit("branch", () => {
      replace(DOC, 5, "branch's line 5");
      replace(DOC, 15, "branch's more 4");
    });
    const before = key();
    const userAttributes = join(root, "..", `${root.split("/").at(-1)}.attributes`);
    dirs.push(userAttributes);
    writeFileSync(userAttributes, "* binary\n");
    writeFileSync(join(root, ".git", "info", "attributes"), "* -diff diff=probe\n");
    for (const [name, value] of [
      ["diff.algorithm", "histogram"],
      ["diff.context", "10"],
      ["diff.interHunkContext", "20"],
      ["diff.noprefix", "true"],
      ["diff.suppressBlankEmpty", "true"],
      ["diff.indentHeuristic", "false"],
      ["diff.probe.binary", "true"],
      ["diff.probe.algorithm", "patience"],
      ["core.autocrlf", "true"],
      ["core.attributesFile", userAttributes],
    ]) {
      git("config", name, value);
    }
    vi.stubEnv("GIT_DIFF_OPTS", "--unified=10");
    expect(key()).toBe(before);
  });

  it("hunkText drops line numbers and function names, keeps whitespace, and numbers the place", () => {
    const base = text(["a", "b", "c", "x", "a", "b", "c", "d"]);
    const diff = [
      "diff --git a/x b/x",
      "index 1111111..2222222 100644",
      "--- a/x",
      "+++ b/x",
      "@@ -5,3 +5,3 @@ function f() {",
      " a",
      "-b",
      "+b ",
      " c",
      "@@ -8 +8 @@",
      "-d",
      "\\ No newline at end of file",
      "+e",
      "",
    ].join("\n");
    // The first hunk's old side (a, b, c) occurs twice; the hunk is at the second place.
    expect(hunkText(diff, base)).toBe(
      [
        "@@ 1",
        " a",
        "-b",
        "+b ",
        " c",
        "@@ 0",
        "-d",
        "\\ No newline at end of file",
        "+e",
        "",
      ].join("\n"),
    );
    expect(hunkText(diff.replace("@@ -5,3 +5,3", "@@ -1,3 +1,3"), base)).toMatch(/^@@ 0\n/);
    expect(hunkText("diff --git a/x b/x\nold mode 100644\nnew mode 100755\n", base)).toBe("");
    expect(isBinary("a\0b")).toBe(true);
    expect(isBinary("caf\uFFFD x\n")).toBe(true);
    expect(isBinary("a\nb\n")).toBe(false);
    const side = (mode, oid) => ({ mode, oid });
    expect(fileEntry(null, side("100644", "1"), null)).toBe("add 100644 1");
    expect(fileEntry(side("100644", "1"), null, null)).toBe("delete 100644 1");
    expect(fileEntry(side("100644", "1"), side("120000", "2"), null)).toBe(
      "whole 100644 1 120000 2",
    );
    expect(fileEntry(side("100644", "1"), side("100755", "2"), "")).toMatch(
      /^diff 100644 100755 [0-9a-f]{64}$/,
    );
  });
});

// The three collisions named in #263, rebuilt from main's history of 2026-11-22/23 with the
// distances that decided them.
describe("collisions of 2026-11-22/23", () => {
  it("#225 merging #254, #260, then #261 and #262 into docs/architecture.md: far paragraphs keep the key", () => {
    repo({ [DOC]: text(lines(120)) });
    commit("#190: the ship wait paragraph", () => {
      replace(DOC, 80, "A failed read is no failed check (#190).");
      insert(DOC, 80, ["only a failed check there refuses and disarms."]);
    });
    const before = key();
    const merges = [
      () => replace(DOC, 16, "the ESLint plugin bundled into tools/vendor/eslint-plugin.mjs"),
      () => insert(DOC, 40, ["", "**Evidence artifacts.** A run's optional artifacts[] …", ""]),
      () => write(DOC, `${read(DOC)}\n## Metrics\n\nK-2 (#22). …\n`),
    ];
    for (const edit of merges) {
      moveMain(edit);
      expect(mergeKeepsKey(root, ORIGIN_MAIN, [before])).toBe(true);
      const trial = trialMerge(root, ORIGIN_MAIN);
      expect(mergeMain()).toBe(true);
      expect(git("rev-parse", "HEAD^{tree}").trim()).toBe(trial);
      expect(key()).toBe(before);
    }
  });

  it("#261 merging #259 into packages/core/src/index.ts: `stopNext,` inside the new block's context is stale", () => {
    const INDEX = "index.ts";
    repo({
      [INDEX]: text([
        "export {",
        "  GATE_CONFIG_FILE,",
        "  parseGateConfig,",
        "  planCheck,",
        '} from "./gate-config.ts";',
        'export type { GateCheck, GateConfig, PlanContext, ResultLine } from "./gate-config.ts";',
        'export { PolicyError, parsePolicy } from "./policy.ts";',
        'export type { Policy } from "./policy.ts";',
        'export { OUTSIDE_AGENT_PATHS, humanMergeFiles, protectedFiles } from "./policy-paths.ts";',
      ]),
    });
    commit("#250: export the metrics module", () =>
      insert(INDEX, 6, [
        "export {",
        "  CHANGES_COLUMNS,",
        "  changeRows,",
        '} from "./metrics.ts";',
        'export type { BundleEntry, ChangeRow } from "./metrics.ts";',
      ]),
    );
    const before = key();
    moveMain(() => insert(INDEX, 4, ["  stopNext,"]));
    expect(mergeKeepsKey(root, ORIGIN_MAIN, [before])).toBe(false);
    expect(mergeMain()).toBe(true);
    expect(key()).not.toBe(before);
  });

  it("#222 merging #261 into docs/architecture.md: both appended a section, a conflict and a stale key", () => {
    repo({ [DOC]: text(lines(20)) });
    const reference = ["", "## Reference fixtures", "", "V-1 and the web driver …"];
    const metrics = ["", "## Metrics", "", "K-2 (#22). …"];
    commit("#161: reference fixtures", () => insert(DOC, 20, reference));
    const before = key();
    moveMain(() => insert(DOC, 20, metrics));
    expect(trialMerge(root, ORIGIN_MAIN)).toBeNull();
    expect(mergeKeepsKey(root, ORIGIN_MAIN, [before])).toBe(false);
    expect(mergeMain()).toBe(false);
    commit("resolved: both sections", () =>
      write(DOC, text([...lines(20), ...metrics, ...reference])),
    );
    expect(key()).not.toBe(before);
  });
});
