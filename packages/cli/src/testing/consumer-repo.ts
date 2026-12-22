// A repository set up by the real `aletha init` whose planned gate can be green, and the two
// checkouts its pull-request workflow judges: what the tests of the published check runs share.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { initialPolicy } from "@aletha/core";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";
import { BIN, LINES } from "./gate-plan-fixture.ts";

export { BIN };
export const GATE = ".aletha/gate.json";
export const MAP = ".agents/skills/verify-app/features/counter.md";
export const CORRECTIONS = ".aletha/corrections.jsonl";
/** A ticket branch by the policy `init` writes. */
export const TICKET_BRANCH = `${initialPolicy({ repo: "acme/x" }).branchPrefix}7-count`;

/**
 * Without inherited `GIT_*` variables or user git config, with a fixed identity, and without what
 * would name another branch, another judge or a proof run around the test.
 */
const DROPPED = /^(?:GIT_|GITHUB_|ALETHA_)/;
export const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !DROPPED.test(key))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
};

const SKILL = `---
name: verify-app
description: Drive the counter app and record what a user sees. Use when a change touches the counter.
---

# Verify the app

Run \`aletha verify drive counter\`.
`;

/** Runs `file args` in `cwd`; its trimmed stdout, or an error with what it printed. */
export function run(cwd: string, file: string, args: readonly string[]): string {
  const result = spawnSync(file, args, { cwd, env: ENV, encoding: "utf8" });
  if (result.status === 0) return result.stdout.trim();
  throw new Error(`${file} ${args.join(" ")}: ${result.stdout}${result.stderr}`);
}

export const git = (cwd: string, ...args: string[]): string => run(cwd, "git", args);
export const aletha = (cwd: string, ...args: string[]): string =>
  run(cwd, process.execPath, [BIN, ...args]);

export function commit(cwd: string, message: string): void {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
}

/**
 * A Rust repository after `aletha init --repo acme/x`, its first baseline and a `verify-app`
 * skill, committed on `main` with `refs/remotes/origin/main` at it, then on `TICKET_BRANCH`. Rust,
 * because its static ratchet row runs Aletha's own rules alone and so needs no tool installed.
 */
export function consumerRepo(dir: string, level: string): string {
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, "Cargo.toml"), '[package]\nname = "app"\nversion = "0.1.0"\n');
  writeFileSync(join(dir, "src/main.rs"), "fn main() {}\n");
  writeFileSync(join(dir, ".github/workflows/ci.yml"), "");
  aletha(dir, "init", "--repo", "acme/x", "--cli", LINES.cli, "--harness", "claude");
  mkdirSync(dirname(join(dir, MAP)), { recursive: true });
  cpSync(join(level, MAP), join(dir, MAP));
  writeFileSync(join(dir, ".agents/skills/verify-app/SKILL.md"), SKILL);
  const rules = ".aletha/.cache/rules.sarif";
  mkdirSync(join(dir, ".aletha/.cache"), { recursive: true });
  aletha(dir, "rules", "--out", rules);
  aletha(dir, "ratchet", "update", "--init", "--sarif", rules);
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  commit(dir, "chore: set up aletha");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "switch", "-q", "-c", TICKET_BRANCH);
  return dir;
}

/** Captures the ticket's one proof on the tree as it is, and commits the bundle. */
export function capture(dir: string): void {
  aletha(dir, "evidence", "run", "P1", "it counts", "--", "true");
  commit(dir, "chore(evidence): P1");
}

/** The commit `dir` has checked out. */
export const headOf = (dir: string): string => git(dir, "rev-parse", "HEAD");

/**
 * `base/` and `pr/` below `into` as the job `judge` has them: the tip of `main`, and the head
 * commit of `dir` detached, each with every branch as a remote one (`fetch-depth: 0`).
 */
export function checkouts(
  dir: string,
  into: string,
): { readonly base: string; readonly pr: string } {
  mkdirSync(into, { recursive: true });
  const base = join(into, "base");
  const pr = join(into, "pr");
  git(into, "clone", "-q", "--branch", "main", dir, base);
  git(into, "clone", "-q", "--branch", "main", dir, pr);
  git(pr, "checkout", "-q", "--detach", headOf(dir));
  return { base, pr };
}

/** Rewrites the file at `path` below `dir` with `change` of its text. */
export function edit(dir: string, path: string, change: (text: string) => string): void {
  const file = join(dir, path);
  writeFileSync(file, change(readFileSync(file, "utf8")));
}
