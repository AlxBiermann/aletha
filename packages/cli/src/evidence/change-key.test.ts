import { spawnSync } from "node:child_process";
import {
  chmodSync,
  constants,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { staleReason } from "@aletha/core";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { branchChangeKey } from "./change-key.ts";

// The product's change key against Stage 0's (`tools/lib/change-key.mjs`, #263) on small git
// histories built here: `main` is a real branch whose tip is also `refs/remotes/origin/main`, the
// ticket branch merges it as `ship` does. In every case both return the same string before and
// after, and the product's verdict on the recorded key (`staleReason`) is the one the case names,
// which is also Stage 0's trial-merge verdict (`mergeKeepsKey`) for a merge of `main`. Both run in
// this process, so git reads no global or system config and no inherited GIT_* variable.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const ORIGIN_MAIN = "refs/remotes/origin/main";

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(pathToFileURL(join(REPO_ROOT, "tools/lib/change-key.mjs")).href)) as {
  changeKey: (root: string) => string;
  mergeKeepsKey: (root: string, ref: string, recorded: string[]) => boolean;
};

const lines = (n: number, prefix = "line") =>
  Array.from({ length: n }, (_, i) => `${prefix} ${String(i + 1)}`);
const text = (rows: readonly string[]) => `${rows.join("\n")}\n`;
const latin1 = (word: string) => Buffer.from(text([...lines(5), `${word} x`]), "latin1");

let root = "";
/** Stage 0's trial-merge verdict on the last merge of `main`, or null without one. */
let predicted: boolean | null = null;
let recorded = "";
const dirs: string[] = [];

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
  predicted = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Built repos by their `files`: each `repo` call with the same files clones one. */
const templates = new Map<string, string>();
afterAll(() => {
  for (const dir of templates.values()) rmSync(dir, { recursive: true, force: true });
});
const CLONE = {
  recursive: true,
  mode: constants.COPYFILE_FICLONE,
  verbatimSymlinks: true,
  preserveTimestamps: true,
} as const;

function git(...args: string[]): { status: number | null; stdout: string } {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout };
}

function gitOk(...args: string[]): string {
  const result = git(...args);
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: exit ${String(result.status)}`);
  return result.stdout;
}

const write = (path: string, content: string | Buffer) => {
  writeFileSync(join(root, path), content);
};
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Inserts `rows` after line `after` (1-based) of `path`. */
function insert(path: string, after: number, rows: readonly string[]): void {
  const all = read(path).split("\n");
  all.splice(after, 0, ...rows);
  write(path, all.join("\n"));
}

/** Replaces line `at` (1-based) of `path` with `row`. */
function replace(path: string, at: number, row: string): void {
  const all = read(path).split("\n");
  all[at - 1] = row;
  write(path, all.join("\n"));
}

/** A repo whose `main` holds `files` (path → content), on the ticket branch, nothing changed. */
function repo(files: Record<string, string | Buffer>): void {
  root = mkdtempSync(join(tmpdir(), "aletha-change-key-"));
  dirs.push(root);
  const key = JSON.stringify(
    Object.entries(files).map(([path, content]) =>
      typeof content === "string" ? [path, content] : [path, null, content.toString("base64")],
    ),
  );
  const template = templates.get(key);
  if (template !== undefined) {
    cpSync(template, root, CLONE);
    // The copy's files have new inodes: one refresh, or git takes every file as changed.
    gitOk("update-index", "-q", "--refresh");
    return;
  }
  initScratchGit({ cwd: root, env: process.env, quiet: true, branch: "main" });
  for (const [path, content] of Object.entries(files)) write(path, content);
  gitOk("add", "-A");
  gitOk("commit", "-q", "-m", "base");
  gitOk("update-ref", ORIGIN_MAIN, "main");
  gitOk("switch", "-q", "-c", "agent/1-probe");
  const copy = mkdtempSync(join(tmpdir(), "aletha-change-key-template-"));
  cpSync(root, copy, CLONE);
  templates.set(key, copy);
}

function addSubmodule(): void {
  initScratchGit({ cwd: root, env: process.env, target: "sub", quiet: true, branch: "main" });
  gitOk("-C", "sub", "commit", "-q", "--allow-empty", "-m", "sub one");
  const head = gitOk("-C", "sub", "rev-parse", "HEAD").trim();
  gitOk("update-index", "--add", "--cacheinfo", `160000,${head},sub`);
}

/** Commits what `edit()` writes (an empty commit when it changes nothing). */
function commit(message: string, edit: () => void = () => undefined): void {
  edit();
  gitOk("add", "-A");
  gitOk("commit", "-q", "--allow-empty", "-m", message);
}

/**
 * `main` gets the commit `edit()` makes and origin/main moves to it; Stage 0 predicts by a trial
 * merge whether merging it keeps the recorded key; then the branch merges it. A conflict is
 * resolved by `resolve()` and committed. Throws when git's verdict on the conflict is not the
 * expected one (`resolve` given or not).
 */
function mergeMain(edit: () => void, resolve?: () => void): void {
  gitOk("switch", "-q", "main");
  commit("main moves", edit);
  gitOk("update-ref", ORIGIN_MAIN, "main");
  gitOk("switch", "-q", "agent/1-probe");
  predicted = stage0.mergeKeepsKey(root, ORIGIN_MAIN, [recorded]);
  const clean = git("merge", "-q", "--no-edit", ORIGIN_MAIN).status === 0;
  expect(clean, "merge of main is clean").toBe(resolve === undefined);
  if (resolve) commit("resolved by hand", resolve);
}

/** Both keys of the checkout; throws unless they are the same string. */
function bothKeys(): string {
  const product = branchChangeKey(root);
  expect(product).toBe(stage0.changeKey(root));
  return product;
}

interface Case {
  readonly name: string;
  readonly files: Record<string, string | Buffer>;
  /** The branch's change, committed before the key is recorded. */
  readonly branch: () => void;
  /** What happens after: a merge of `main` (`mergeMain`) or the branch's next edit. */
  readonly then: () => void;
  /** Whether the recorded key is still current afterwards. */
  readonly current: boolean;
}

const DOC = "doc.md";
const ROWS = { [DOC]: text(lines(12, "| row")) };
const branchRow = () => {
  insert(DOC, 9, ["| branch row"]);
};

const CASES: readonly Case[] = [
  {
    name: "nothing changed; main edits a file",
    files: { [DOC]: text(lines(10)) },
    branch: () => undefined,
    then: () => {
      mergeMain(() => {
        replace(DOC, 5, "main's line 5");
      });
    },
    current: true,
  },
  {
    name: "a changed line; main edits another file",
    files: { [DOC]: text(lines(10)), "other.txt": "other\n" },
    branch: () => {
      replace(DOC, 5, "branch's line 5");
    },
    then: () => {
      mergeMain(() => {
        write("other.txt", "other, edited on main\n");
      });
    },
    current: true,
  },
  {
    name: "main adds a row with four unchanged lines between it and the branch's row",
    files: ROWS,
    branch: branchRow,
    then: () => {
      mergeMain(() => {
        insert(DOC, 5, ["| main row"]);
      });
    },
    current: true,
  },
  {
    name: "main edits a row with two unchanged lines between it and the branch's row",
    files: ROWS,
    branch: branchRow,
    then: () => {
      mergeMain(() => {
        replace(DOC, 7, "| row 7, edited on main");
      });
    },
    current: false,
  },
  {
    name: "the branch moves its edit to another place with the same lines around it",
    files: { "a.txt": text(["a", "b", "c", "x", "a", "b", "c", "y"]) },
    branch: () => {
      insert("a.txt", 2, ["new"]);
    },
    then: () => {
      commit("move", () => {
        write("a.txt", text(["a", "b", "c", "x", "a", "b", "new", "c", "y"]));
      });
    },
    current: false,
  },
  {
    name: "a renamed file; main edits another file",
    files: { "old.txt": text(lines(10)), "other.txt": "other\n" },
    branch: () => {
      gitOk("mv", "old.txt", "new.txt");
    },
    then: () => {
      mergeMain(() => {
        write("other.txt", "other, edited on main\n");
      });
    },
    current: true,
  },
  {
    name: "a renamed file; main edits it far from any line, which the merge carries over",
    files: { "old.txt": text(lines(30)) },
    branch: () => {
      gitOk("mv", "old.txt", "new.txt");
    },
    then: () => {
      mergeMain(() => {
        replace("old.txt", 28, "main's line 28");
      });
    },
    current: false,
  },
  {
    name: "a deleted file; main edits another file",
    files: { [DOC]: text(lines(10)), "other.txt": "other\n" },
    branch: () => {
      rmSync(join(root, DOC));
    },
    then: () => {
      mergeMain(() => {
        write("other.txt", "other, edited on main\n");
      });
    },
    current: true,
  },
  {
    name: "a deleted file; main edits it, the conflict resolved by deleting it",
    files: { [DOC]: text(lines(30)), "other.txt": "other\n" },
    branch: () => {
      rmSync(join(root, DOC));
    },
    then: () => {
      mergeMain(
        () => {
          replace(DOC, 28, "main's line 28");
        },
        () => {
          gitOk("rm", "-q", DOC);
        },
      );
    },
    current: false,
  },
  {
    name: "a binary file; main edits another file",
    files: { "image.bin": "\0\u0001base\n", "other.txt": "other\n" },
    branch: () => {
      write("image.bin", "\0\u0001branch\n");
    },
    then: () => {
      mergeMain(() => {
        write("other.txt", "other, edited on main\n");
      });
    },
    current: true,
  },
  {
    name: "a binary file; main changes it too, resolved by keeping the branch's",
    files: { "image.bin": "\0\u0001base\n" },
    branch: () => {
      write("image.bin", "\0\u0001branch\n");
    },
    then: () => {
      mergeMain(
        () => {
          write("image.bin", "\0\u0001main\n");
        },
        () => {
          gitOk("checkout", "--ours", "--", "image.bin");
        },
      );
    },
    current: false,
  },
  {
    name: "a byte that is not UTF-8 swapped for another",
    files: { "menu.txt": latin1("caf\u00e9") },
    branch: () => {
      write("menu.txt", latin1("caf\u00e8"));
    },
    then: () => {
      commit("another byte", () => {
        write("menu.txt", latin1("caf\u00ea"));
      });
    },
    current: false,
  },
  {
    name: "a mode change; main edits the same file",
    files: { "run.sh": text(lines(10, "echo")) },
    branch: () => {
      chmodSync(join(root, "run.sh"), 0o755);
    },
    then: () => {
      mergeMain(() => {
        replace("run.sh", 2, "echo main");
      });
    },
    current: true,
  },
  {
    name: "a symlink; main edits another file",
    files: { [DOC]: text(lines(10)), "other.txt": "other\n" },
    branch: () => {
      symlinkSync(DOC, join(root, "link"));
    },
    then: () => {
      mergeMain(() => {
        write("other.txt", "other, edited on main\n");
      });
    },
    current: true,
  },
  {
    name: "an untracked file and an uncommitted edit after the record",
    files: { [DOC]: text(lines(10)) },
    branch: () => {
      replace(DOC, 8, "branch's line 8");
    },
    then: () => {
      write("untracked.txt", "untracked\n");
      replace(DOC, 2, "uncommitted line 2");
    },
    current: false,
  },
  {
    name: "a conflict resolved by hand",
    files: { [DOC]: text(lines(10)) },
    branch: () => {
      replace(DOC, 5, "branch's line 5");
    },
    then: () => {
      mergeMain(
        () => {
          replace(DOC, 5, "main's line 5");
        },
        () => {
          replace(DOC, 5, "branch's and main's line 5");
        },
      );
    },
    current: false,
  },
  {
    name: "a submodule gitlink added (no checkout); main edits another file",
    files: { "other.txt": "other\n" },
    branch: () => {
      mkdirSync(join(root, "sub"));
      gitOk(
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${gitOk("rev-parse", "HEAD").trim()},sub`,
      );
    },
    then: () => {
      mergeMain(() => {
        write("other.txt", "other, edited on main\n");
      });
    },
    current: true,
  },
  {
    name: "a checked-out submodule gitlink; its checked-out commit moves after the record",
    files: { "other.txt": "other\n" },
    branch: addSubmodule,
    then: () => {
      gitOk("-C", "sub", "commit", "-q", "--allow-empty", "-m", "sub two");
    },
    current: false,
  },
  {
    name: "250 added files, more than one git batch; main edits another file",
    files: { "other.txt": "other\n" },
    branch: () => {
      mkdirSync(join(root, "many"));
      for (let i = 0; i < 250; i++) write(`many/f${String(i)}.txt`, `file ${String(i)}\n`);
    },
    then: () => {
      mergeMain(() => {
        write("other.txt", "other, edited on main\n");
      });
    },
    current: true,
  },
  {
    name: "a regular file turned into a symlink; main edits another file",
    files: { "a.txt": text(lines(5)), "target.txt": "t\n", "other.txt": "other\n" },
    branch: () => {
      rmSync(join(root, "a.txt"));
      symlinkSync("target.txt", join(root, "a.txt"));
    },
    then: () => {
      mergeMain(() => {
        write("other.txt", "other, edited on main\n");
      });
    },
    current: true,
  },
];

it("change key copies inherit maintenance settings", () => {
  function fixtureHead(date: string): string {
    // Rebuilding instead of copying the template would give the second commit a different SHA.
    vi.stubEnv("GIT_COMMITTER_DATE", date);
    repo({ "cache.txt": "base\n" });
    expect(gitOk("config", "--local", "--get", "gc.auto").trim()).toBe("0");
    expect(gitOk("config", "--local", "--get", "maintenance.auto").trim()).toBe("false");
    // Check the copied index before status can refresh it.
    gitOk("diff-index", "--quiet", "HEAD");
    expect(gitOk("status", "--porcelain")).toBe("");
    const head = gitOk("rev-parse", "HEAD");
    expect(head).toBe(gitOk("rev-parse", ORIGIN_MAIN));
    return head;
  }

  const base = fixtureHead("2026-11-01T10:00:00Z");
  const first = root;
  write("cache.txt", "dirty\n");
  expect(fixtureHead("2026-11-02T10:00:00Z")).toBe(base);
  expect(root).not.toBe(first);
});

describe("changeHash equals Stage 0's change key", () => {
  it.each(CASES)("$name", ({ files, branch, then, current }) => {
    repo(files);
    commit("branch", branch);
    recorded = bothKeys();
    then();
    const now = bothKeys();
    expect(staleReason(recorded, now) === null, "current by the product").toBe(current);
    if (predicted !== null) expect(predicted, "Stage 0's trial merge").toBe(current);
  });

  it("is the sha256 of nothing on a branch that changes nothing, and keys a subdirectory's file", () => {
    repo({ [DOC]: text(lines(3)) });
    expect(bothKeys()).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    mkdirSync(join(root, "sub dir"));
    write("sub dir/ä.txt", "new\n");
    expect(bothKeys()).not.toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it("keys a checked-out submodule by its own HEAD under an inherited GIT_DIR, as in a git hook", () => {
    repo({ "other.txt": "other\n" });
    commit("branch: a checked-out submodule", addSubmodule);
    const plain = bothKeys();
    vi.stubEnv("GIT_DIR", join(root, ".git"));
    expect(bothKeys()).toBe(plain);
  });

  it("keys a file replaced by a plain directory as deleted in both", () => {
    repo({ "a.txt": "a\n", "other.txt": "other\n" });
    const before = bothKeys();
    rmSync(join(root, "a.txt"));
    mkdirSync(join(root, "a.txt"));
    write("a.txt/inner.txt", "inner\n");
    expect(bothKeys()).not.toBe(before);
  });

  it("leaves out .delos/receipts/, written or committed, and keys the rest of .delos/ in both", () => {
    repo({ "a.txt": "a\n" });
    commit("branch", () => {
      write("a.txt", "b\n");
    });
    const before = bothKeys();
    mkdirSync(join(root, ".delos/receipts"), { recursive: true });
    write(".delos/receipts/1.json", "{}\n");
    expect(bothKeys()).toBe(before);
    commit("receipt");
    expect(bothKeys()).toBe(before);
    mkdirSync(join(root, ".delos/keys/local"), { recursive: true });
    write(".delos/keys/local/a.pub", "key\n");
    expect(bothKeys()).not.toBe(before);
  });

  it("leaves out .delos/receipts/ when the branch deletes a receipt, removed or committed", () => {
    repo({ "a.txt": "a\n" });
    gitOk("switch", "-q", "main");
    commit("main: a receipt", () => {
      mkdirSync(join(root, ".delos/receipts"), { recursive: true });
      write(".delos/receipts/1.json", "{}\n");
    });
    gitOk("update-ref", ORIGIN_MAIN, "main");
    gitOk("switch", "-q", "agent/1-probe");
    gitOk("merge", "-q", "--ff-only", ORIGIN_MAIN);
    commit("branch", () => {
      write("a.txt", "b\n");
    });
    const before = bothKeys();
    rmSync(join(root, ".delos/receipts/1.json"));
    expect(bothKeys()).toBe(before);
    commit("delete the receipt");
    expect(bothKeys()).toBe(before);
  });

  it.each([
    [
      "a file under .delos/receiptsX/",
      () => {
        mkdirSync(join(root, ".delos/receiptsX"), { recursive: true });
        write(".delos/receiptsX/a", "x\n");
      },
    ],
    [
      "a file .delos/receipts",
      () => {
        mkdirSync(join(root, ".delos"));
        write(".delos/receipts", "x\n");
      },
    ],
    [
      "a symlink .delos/receipts",
      () => {
        mkdirSync(join(root, ".delos"));
        symlinkSync("../a.txt", join(root, ".delos/receipts"));
      },
    ],
  ])("keys %s in both, as it lies under no unkeyed root", (_name, edit) => {
    repo({ "a.txt": "a\n" });
    const before = bothKeys();
    edit();
    expect(bothKeys()).not.toBe(before);
  });
});
