import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { workTreeFingerprint } from "./fingerprint.ts";

/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo.
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** A shell command in `cwd`: the change comes from outside any edit tool. */
function sh(cwd: string, command: string): void {
  const result = spawnSync("sh", ["-c", command], { cwd, encoding: "utf8", env: ENV });
  if (result.status !== 0) throw new Error(`sh ${command}: ${result.stderr}`);
}

/** A repo on `main` with `a.txt` and a `.gitignore` for `*.log` and `deps/`, committed. */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-fingerprint-"));
  dirs.push(dir);
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  writeFileSync(join(dir, "a.txt"), "one\n");
  writeFileSync(join(dir, ".gitignore"), "*.log\ndeps/\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

const fingerprint = (dir: string) => workTreeFingerprint(dir, ENV);

/** Fingerprints before and after `change`. */
function across(dir: string, change: () => void): [string, string] {
  const before = fingerprint(dir);
  change();
  return [before, fingerprint(dir)];
}

describe("fingerprint: changes the session made", () => {
  it("is 64 hex characters and the same for the same work tree", SLOW, () => {
    const dir = repo();
    expect(fingerprint(dir)).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint(dir)).toBe(fingerprint(dir));
  });

  it("changes on a shell edit of an already modified file", SLOW, () => {
    const dir = repo();
    sh(dir, "printf 'two\\n' >> a.txt");
    const [before, after] = across(dir, () => {
      sh(dir, "sed -i.bak 's/two/three/' a.txt && rm a.txt.bak");
    });
    expect(after).not.toBe(before);
  });

  it("changes on a new untracked file", SLOW, () => {
    const dir = repo();
    const [before, after] = across(dir, () => {
      sh(dir, "mkdir -p gen && echo out > gen/b.txt");
    });
    expect(after).not.toBe(before);
  });

  it("changes on a staged change", SLOW, () => {
    const dir = repo();
    appendFileSync(join(dir, "a.txt"), "two\n");
    const [before, after] = across(dir, () => {
      git(dir, "add", "a.txt");
    });
    expect(after).not.toBe(before);
  });

  it("changes on a commit", SLOW, () => {
    const dir = repo();
    appendFileSync(join(dir, "a.txt"), "two\n");
    git(dir, "add", "a.txt");
    const [before, after] = across(dir, () => {
      git(dir, "commit", "-q", "-m", "two");
    });
    expect(after).not.toBe(before);
  });

  it("changes on a checkout of another branch, at the same commit too", SLOW, () => {
    const dir = repo();
    const [before, after] = across(dir, () => {
      git(dir, "switch", "-q", "-c", "other");
    });
    expect(after).not.toBe(before);
  });

  it("changes on a deleted file, and on an edit of a renamed one", SLOW, () => {
    const dir = repo();
    const [present, deleted] = across(dir, () => {
      unlinkSync(join(dir, "a.txt"));
    });
    expect(deleted).not.toBe(present);
    git(dir, "checkout", "--", "a.txt");
    git(dir, "mv", "a.txt", "moved.txt");
    const [renamed, edited] = across(dir, () => {
      appendFileSync(join(dir, "moved.txt"), "two\n");
    });
    expect(edited).not.toBe(renamed);
  });

  it("changes when a tracked file is moved into .aletha/.cache with git mv", SLOW, () => {
    const dir = repo();
    mkdirSync(join(dir, ".aletha/.cache"), { recursive: true });
    const [before, moved] = across(dir, () => {
      git(dir, "mv", "a.txt", ".aletha/.cache/a.txt");
    });
    expect(moved).not.toBe(before);
  });
});

describe("fingerprint: what does not count", () => {
  it("stays the same for an edit of a git-ignored file", SLOW, () => {
    const dir = repo();
    writeFileSync(join(dir, "build.log"), "first\n");
    const [before, after] = across(dir, () => {
      sh(dir, "echo second >> build.log && mkdir -p deps && echo x > deps/y.js");
    });
    expect(after).toBe(before);
  });

  it("stays the same for files under .aletha/.cache, ignored or not", SLOW, () => {
    const dir = repo();
    const [before, after] = across(dir, () => {
      mkdirSync(join(dir, ".aletha/.cache/sessions"), { recursive: true });
      writeFileSync(join(dir, ".aletha/.cache/sessions/x.json"), "{}\n");
      writeFileSync(join(dir, ".aletha/.cache/stop-state.json"), "{}\n");
    });
    expect(after).toBe(before);
  });

  it("stays the same for the stop hook's usage and rounds lines in a bundle", SLOW, () => {
    const dir = repo();
    const [before, after] = across(dir, () => {
      mkdirSync(join(dir, ".aletha/evidence/7"), { recursive: true });
      writeFileSync(join(dir, ".aletha/evidence/7/usage.jsonl"), "{}\n");
      writeFileSync(join(dir, ".aletha/evidence/7/rounds.jsonl"), "{}\n");
    });
    expect(after).toBe(before);
  });

  it("changes for any other file in a bundle", SLOW, () => {
    const dir = repo();
    const [before, after] = across(dir, () => {
      mkdirSync(join(dir, ".aletha/evidence/7"), { recursive: true });
      writeFileSync(join(dir, ".aletha/evidence/7/summary.md"), "x\n");
    });
    expect(after).not.toBe(before);
  });

  it("is not redirected by GIT_LITERAL_PATHSPECS, GIT_DIR or GIT_WORK_TREE", SLOW, () => {
    const dir = repo();
    const other = repo();
    appendFileSync(join(other, "a.txt"), "elsewhere\n");
    const redirected = {
      ...ENV,
      GIT_LITERAL_PATHSPECS: "1",
      GIT_DIR: join(other, ".git"),
      GIT_WORK_TREE: other,
    };
    const clean = fingerprint(dir);
    expect(workTreeFingerprint(dir, redirected)).toBe(clean);
    mkdirSync(join(dir, ".aletha/.cache"), { recursive: true });
    writeFileSync(join(dir, ".aletha/.cache/stop-state.json"), "{}\n");
    expect(workTreeFingerprint(dir, redirected)).toBe(clean);
    writeFileSync(join(dir, "new.txt"), "x\n");
    expect(workTreeFingerprint(dir, redirected)).not.toBe(clean);
  });
});

describe("fingerprint: edge cases", () => {
  it("works on a detached HEAD, which differs from the branch at the same commit", SLOW, () => {
    const dir = repo();
    const [branch, detached] = across(dir, () => {
      git(dir, "checkout", "-q", "--detach");
    });
    expect(detached).toMatch(/^[0-9a-f]{64}$/);
    expect(detached).not.toBe(branch);
  });

  it("works on an unborn branch, before the first commit", SLOW, () => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-fingerprint-"));
    dirs.push(dir);
    initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
    const [empty, untracked] = across(dir, () => {
      writeFileSync(join(dir, "new.txt"), "x\n");
    });
    expect(untracked).not.toBe(empty);
  });

  it("throws outside a git work tree", SLOW, () => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-fingerprint-"));
    dirs.push(dir);
    expect(() => fingerprint(dir)).toThrow(/git .* failed: fatal: not a git repository/);
  });

  it("reads a name with a space and a newline as one path", SLOW, () => {
    const dir = repo();
    const name = join(dir, "a b\nc.txt");
    writeFileSync(name, "one\n");
    const [before, after] = across(dir, () => {
      writeFileSync(name, "two\n");
    });
    expect(after).not.toBe(before);
  });

  it("hashes a symlink's target, never following it", SLOW, () => {
    const dir = repo();
    const outside = mkdtempSync(join(tmpdir(), "aletha-fingerprint-target-"));
    dirs.push(outside);
    writeFileSync(join(outside, "t.txt"), "one\n");
    symlinkSync(join(outside, "t.txt"), join(dir, "link"));
    const [linked, targetEdited] = across(dir, () => {
      writeFileSync(join(outside, "t.txt"), "two\n");
    });
    expect(targetEdited).toBe(linked);
    const [before, retargeted] = across(dir, () => {
      unlinkSync(join(dir, "link"));
      symlinkSync("a.txt", join(dir, "link"));
    });
    expect(retargeted).not.toBe(before);
  });

  it("sees one changed file in a large untracked directory", SLOW, () => {
    const dir = repo();
    for (let group = 0; group < 20; group += 1) {
      mkdirSync(join(dir, `big/${String(group)}`), { recursive: true });
      for (let file = 0; file < 100; file += 1) {
        writeFileSync(join(dir, `big/${String(group)}/${String(file)}.txt`), `${String(file)}\n`);
      }
    }
    const [before, after] = across(dir, () => {
      writeFileSync(join(dir, "big/19/99.txt"), "changed\n");
    });
    expect(after).not.toBe(before);
  });
});
