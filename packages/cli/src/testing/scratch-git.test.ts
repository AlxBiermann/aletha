import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { configureScratchGit, initScratchGit } from "./index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A surrounding checkout and private global config with deliberately different settings. */
function enclosingRepo() {
  const cwd = mkdtempSync(join(tmpdir(), "aletha-scratch-git-"));
  dirs.push(cwd);
  const global = join(cwd, "gitconfig");
  const local = join(cwd, ".git/config");
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: global,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  writeFileSync(
    global,
    "[init]\n defaultBranch = inherited\n[user]\n name = probe\n email = probe@example.invalid\n",
  );
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: "pipe" }).trim();
  const before = readFileSync(global, "utf8");
  initScratchGit({ cwd, env });
  git(cwd, "config", "--local", "gc.auto", "42");
  git(cwd, "config", "--local", "maintenance.auto", "true");
  const parent = readFileSync(local, "utf8");
  function expectUnchanged() {
    expect(readFileSync(global, "utf8")).toBe(before);
    expect(readFileSync(local, "utf8")).toBe(parent);
  }
  return { cwd, env, git, expectUnchanged };
}

it("sets local maintenance before first use", () => {
  const { cwd, env, git, expectUnchanged } = enclosingRepo();
  function expectLocal(dir: string) {
    expect(git(dir, "config", "--local", "--get", "gc.auto")).toBe("0");
    expect(git(dir, "config", "--local", "--get", "maintenance.auto")).toBe("false");
  }

  const repo = join(cwd, "repo");
  mkdirSync(repo);
  initScratchGit({ cwd: repo, env, quiet: true, branch: "trunk" });
  expectLocal(repo);
  expect(git(repo, "symbolic-ref", "HEAD")).toBe("refs/heads/trunk");
  const copy = join(cwd, "copy");
  git(repo, "commit", "--allow-empty", "-m", "base");
  cpSync(repo, copy, { recursive: true });
  expectLocal(copy);
  expect(git(copy, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "HEAD"));

  const target = "nested/work tree";
  initScratchGit({ cwd, env, target });
  expectLocal(join(cwd, target));
  expect(git(join(cwd, target), "symbolic-ref", "HEAD")).toBe("refs/heads/inherited");

  const origin = join(cwd, "origin.git");
  initScratchGit({ cwd, env, target: origin, bare: true });
  expectLocal(origin);
  expect(git(origin, "rev-parse", "--is-bare-repository")).toBe("true");

  const clone = join(cwd, "clone");
  git(cwd, "clone", "-q", repo, clone);
  configureScratchGit({ cwd: clone, env });
  expectLocal(clone);
  expectUnchanged();
});

it("refuses a failed scratch init and never configures the enclosing repo", () => {
  const { cwd, env, expectUnchanged } = enclosingRepo();
  writeFileSync(join(cwd, "file"), "not a directory");
  expect(() => {
    initScratchGit({ cwd, env, target: "file/repo" });
  }).toThrow(/git init/);
  mkdirSync(join(cwd, "not-a-clone"));
  expect(() => {
    configureScratchGit({ cwd, env, target: "not-a-clone" });
  }).toThrow(/config/);
  expectUnchanged();
});
