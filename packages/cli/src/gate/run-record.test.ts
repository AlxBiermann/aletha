import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseRoundsFile } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

// #866: `aletha gate run --record pre-push` appends a red run to the ticket's rounds file; a
// recording that fails leaves the report and the exit code as they were.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURES = join(REPO_ROOT, "fixtures/gate");
const ROUNDS = ".aletha/evidence/7/rounds.jsonl";
/** Tests here run git as child processes. */
const SLOW = { timeout: 30_000 };

/** The environment without inherited `GIT_*` variables or user git config, with a fixed identity. */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
};

const RED_REPORT = [
  "✔ always-green",
  "✖ always-red",
  "",
  "✖ always-red",
  "red on purpose",
  "fix: make it green",
  "",
  "gate: RED (always-red)",
  "",
].join("\n");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * A copy of `fixtures/gate/record` (policy prefix `bot/`) with `red.json` and `green.json`,
 * committed on `main` and switched to `branch` (default: ticket branch 7).
 */
function repo(branch = "bot/7-probe"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-gate-record-")));
  dirs.push(dir);
  cpSync(join(FIXTURES, "record"), dir, { recursive: true });
  for (const name of ["red.json", "green.json"]) cpSync(join(FIXTURES, name), join(dir, name));
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
  return dir;
}

function gateRun(cwd: string, ...args: string[]) {
  const result = runCli(["gate", "run", ...args], { cwd, env: ENV });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The rounds file's lines without their time, after checking each time is a valid one. */
function rounds(dir: string): unknown[] {
  const path = join(dir, ROUNDS);
  if (!existsSync(path)) return [];
  return parseRoundsFile(readFileSync(path, "utf8")).map((line) => {
    expect(Number.isNaN(Date.parse(line.at))).toBe(false);
    return Object.fromEntries(Object.entries(line).filter(([key]) => key !== "at"));
  });
}

const PRE_PUSH = { schema: 1, source: "pre-push", red: ["always-red"] };
const RECORD = ["--record", "pre-push"];

describe("gate run --record pre-push records a red run in rounds.jsonl", () => {
  it("a red run on a ticket branch appends its line with the red ids", SLOW, () => {
    const dir = repo();
    const run = gateRun(dir, "--config", "red.json", ...RECORD);
    expect(run).toEqual({ code: 1, stdout: RED_REPORT, stderr: "" });
    gateRun(dir, "--config", "red.json", ...RECORD);
    expect(rounds(dir)).toEqual([PRE_PUSH, PRE_PUSH]);
  });

  it("under --root the line goes to the judged tree's bundle", SLOW, () => {
    const dir = repo();
    const caller = realpathSync(mkdtempSync(join(tmpdir(), "aletha-gate-judge-")));
    dirs.push(caller);
    cpSync(join(FIXTURES, "red.json"), join(caller, "red.json"));
    const run = gateRun(caller, "--config", "red.json", "--root", dir, ...RECORD);
    expect(run.code).toBe(1);
    expect(rounds(dir)).toEqual([PRE_PUSH]);
    expect(existsSync(join(caller, ".aletha"))).toBe(false);
  });

  it("inside a git hook of another repo the judged tree's own ticket gets the line", SLOW, () => {
    const judged = repo();
    const caller = repo("bot/9-other");
    // Git sets GIT_DIR (and with a work tree GIT_WORK_TREE) for every hook it runs.
    const env = { ...ENV, GIT_DIR: join(caller, ".git"), GIT_WORK_TREE: caller };
    const args = ["gate", "run", "--config", "red.json", "--root", judged, ...RECORD];
    const run = runCli(args, { cwd: caller, env });
    expect(run.status).toBe(1);
    expect(rounds(judged)).toEqual([PRE_PUSH]);
    expect(existsSync(join(judged, ".aletha/evidence/9"))).toBe(false);
    expect(existsSync(join(caller, ".aletha/evidence"))).toBe(false);
  });

  it(
    "a green run, a run without --record and runs off a ticket branch append nothing",
    SLOW,
    () => {
      const dir = repo();
      expect(gateRun(dir, "--config", "green.json", ...RECORD)).toMatchObject({
        code: 0,
        stderr: "",
      });
      expect(gateRun(dir, "--config", "red.json")).toMatchObject({ code: 1, stderr: "" });
      expect(rounds(dir)).toEqual([]);
      const main = repo("main");
      expect(gateRun(main, "--config", "red.json", ...RECORD)).toMatchObject({
        code: 1,
        stderr: "",
      });
      git(main, "switch", "-q", "--detach");
      expect(gateRun(main, "--config", "red.json", ...RECORD)).toMatchObject({
        code: 1,
        stderr: "",
      });
      expect(existsSync(join(main, ".aletha/evidence"))).toBe(false);
    },
  );
});

describe("gate run --record never changes the verdict", () => {
  it("a missing or invalid policy records nothing and says so in one line", SLOW, () => {
    const dir = repo();
    rmSync(join(dir, ".aletha/policy.json"));
    expect(gateRun(dir, "--config", "red.json", ...RECORD)).toEqual({
      code: 1,
      stdout: RED_REPORT,
      stderr: "gate: rounds not recorded: .aletha/policy.json is missing\n",
    });
    writeFileSync(join(dir, ".aletha/policy.json"), "{}");
    const invalid = gateRun(dir, "--config", "red.json", ...RECORD);
    expect(invalid.stdout).toBe(RED_REPORT);
    expect(invalid.stderr).toMatch(
      /^gate: rounds not recorded: \.aletha\/policy\.json cannot be used: [^\n]+\n$/,
    );
    expect(rounds(dir)).toEqual([]);
  });

  it("a git failure and a write error record nothing and say so in one line", SLOW, () => {
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "aletha-gate-nogit-")));
    dirs.push(plain);
    cpSync(join(FIXTURES, "record"), plain, { recursive: true });
    cpSync(join(FIXTURES, "red.json"), join(plain, "red.json"));
    const outside = gateRun(plain, "--config", "red.json", ...RECORD);
    expect(outside).toMatchObject({ code: 1, stdout: RED_REPORT });
    expect(outside.stderr).toMatch(/^gate: rounds not recorded: `git symbolic-ref HEAD` failed: /);
    expect(outside.stderr.split("\n")).toHaveLength(2);
    const dir = repo();
    mkdirSync(join(dir, ".aletha/evidence"));
    writeFileSync(join(dir, ".aletha/evidence/7"), "a file where the bundle goes\n");
    const blocked = gateRun(dir, "--config", "red.json", ...RECORD);
    expect(blocked).toMatchObject({ code: 1, stdout: RED_REPORT });
    expect(blocked.stderr).toMatch(/^gate: rounds not recorded: [^\n]+\n$/);
  });
});

describe("gate run --record refuses what is no push", () => {
  it("refuses a --record value other than pre-push before the config is read", SLOW, () => {
    const dir = repo();
    const run = gateRun(dir, "--config", "no-such.json", "--record", "later");
    expect(run).toEqual({
      code: 1,
      stdout: "",
      stderr: 'gate: unknown --record "later"; valid: pre-push\n',
    });
    expect(rounds(dir)).toEqual([]);
  });

  it("refuses --record with --edited or --fix and writes nothing", SLOW, () => {
    const dir = repo();
    const edited = gateRun(dir, "--config", "red.json", ...RECORD, "--edited", "red.json");
    expect(edited).toEqual({
      code: 1,
      stdout: "",
      stderr: "gate: --record and --edited exclude each other; such a run is no push\n",
    });
    const fix = gateRun(dir, "--config", "red.json", ...RECORD, "--fix");
    expect(fix).toEqual({
      code: 1,
      stdout: "",
      stderr: "gate: --record and --fix exclude each other; such a run is no push\n",
    });
    expect(rounds(dir)).toEqual([]);
  });
});
