import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { STOP_STATE_PATH, blockedMarkerPath, parseRoundsFile } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { GateRefusal } from "../gate/index.ts";
import { initScratchGit } from "../testing/index.ts";
import { startHook } from "./start.ts";
import { stopHook } from "./stop.ts";
import type { GateRunner } from "./stop.ts";

// #865: every stop the gate judged on a ticket branch appends one line to the ticket's rounds
// file; nothing else does, and a line that cannot be written leaves the verdict as it was.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
const ROUNDS = ".aletha/evidence/7/rounds.jsonl";
/** Tests here run git as child processes. */
const SLOW = { timeout: 30_000 };

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo.
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const REPORT = "✖ x\n✖ y\n\n✖ x\nfailed\n\n✖ y\nfailed\n\ngate: RED (x, y)";
const red: GateRunner = () => Promise.resolve({ report: REPORT, green: false, red: ["x", "y"] });
const green: GateRunner = () =>
  Promise.resolve({ report: "✔ x\n\ngate: GREEN", green: true, red: [] });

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

/** A copy of `fixtures/hook/repo` (prefix `bot/`) committed on `main`, on ticket branch 7. */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-rounds-"));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "switch", "-q", "-c", "bot/7-probe");
  return dir;
}

/** The stop input of session `session` (none: no session id); `active` marks a continuation. */
const stdinOf = (session: string | null, active: boolean) =>
  JSON.stringify({
    ...(session === null ? {} : { session_id: session }),
    stop_hook_active: active,
  });

function stop(dir: string, runner: GateRunner, stdin = stdinOf("s-1", false)) {
  return stopHook({ harness: "claude", stdin, cwd: dir, env: ENV }, runner);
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

const line = (verdict: string, checks: string[], session: string | null = "s-1") => ({
  schema: 1,
  source: "stop",
  session,
  verdict,
  red: checks,
});

describe("hook stop records each judged stop in rounds.jsonl", () => {
  it("a green stop appends its line without red checks", SLOW, async () => {
    const dir = repo();
    expect(await stop(dir, green)).toEqual({ stdout: "", stderr: "" });
    expect(rounds(dir)).toEqual([line("green", [])]);
  });

  it("red stops, the hand-over round and the release each append their line", SLOW, async () => {
    const dir = repo();
    const continued = stdinOf("s-1", true);
    const verdicts: string[] = [];
    for (const stdin of [stdinOf("s-1", false), continued, continued, continued]) {
      const { stdout } = await stop(dir, red, stdin);
      verdicts.push(stdout === "" ? "allow" : "block");
    }
    expect(verdicts).toEqual(["block", "block", "block", "allow"]);
    expect(rounds(dir)).toEqual([
      line("red", ["x", "y"]),
      line("red", ["x", "y"]),
      line("handoff", ["x", "y"]),
      line("red", ["x", "y"]),
    ]);
  });

  it("a stop without a session id records session null", SLOW, async () => {
    const dir = repo();
    await stop(dir, green, stdinOf(null, false));
    expect(rounds(dir)).toEqual([line("green", [], null)]);
  });

  it("a refused gate config is a red stop without red checks", SLOW, async () => {
    const dir = repo();
    const refused: GateRunner = () => Promise.reject(new GateRefusal("gate: no config at x.json"));
    expect((await stop(dir, refused)).stdout).toMatch(/^\{"decision":"block"/);
    expect(rounds(dir)).toEqual([line("red", [])]);
  });

  it("a policy with usage local keeps the rounds file in the bundle", SLOW, async () => {
    const dir = repo();
    const path = join(dir, ".aletha/policy.json");
    const policy = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...policy, usage: "local" }));
    await stop(dir, red);
    expect(rounds(dir)).toEqual([line("red", ["x", "y"])]);
  });
});

describe("hook stop records nothing for a stop the gate did not judge", () => {
  it("off a ticket branch", SLOW, async () => {
    const dir = repo();
    git(dir, "switch", "-q", "main");
    await stop(dir, red);
    expect(existsSync(join(dir, ROUNDS))).toBe(false);
  });

  it("with the ticket's blocked marker", SLOW, async () => {
    const dir = repo();
    mkdirSync(join(dir, ".aletha/.cache"), { recursive: true });
    writeFileSync(join(dir, blockedMarkerPath(7)), "");
    await stop(dir, red);
    expect(existsSync(join(dir, ROUNDS))).toBe(false);
  });

  it("for an untouched session", SLOW, async () => {
    const dir = repo();
    startHook({ harness: "claude", stdin: '{"session_id":"s-1"}', cwd: dir, env: ENV });
    expect((await stop(dir, red)).stderr).toMatch(/changed nothing in the work tree/);
    expect(existsSync(join(dir, ROUNDS))).toBe(false);
  });

  it("for a gate the budget cut off", SLOW, async () => {
    const dir = repo();
    const report = "✖ b\n\n✖ b\ntimed out after the gate's budget of 9 s\n\ngate: RED (b)";
    const cut: GateRunner = () =>
      Promise.resolve({ report, green: false, red: ["b"], outOfBudget: ["b"] });
    expect((await stop(dir, cut)).stdout).toBe("");
    expect(existsSync(join(dir, ROUNDS))).toBe(false);
  });

  it("for a hook failure", SLOW, async () => {
    const dir = repo();
    const broken: GateRunner = () => Promise.reject(new Error("boom"));
    expect((await stop(dir, broken)).stdout).toMatch(/hook stop: internal error: boom/);
    expect(existsSync(join(dir, ROUNDS))).toBe(false);
  });
});

describe("hook stop: rounds not recorded", () => {
  it("does not create a ticket folder through a linked evidence directory", SLOW, async () => {
    const dir = repo();
    const target = join(dir, "other");
    mkdirSync(target);
    symlinkSync(target, join(dir, ".aletha/evidence"), "dir");
    const result = await stop(dir, red);
    expect(result.stdout).toMatch(/^\{"decision":"block"/);
    expect(result.stderr).toMatch(/^hook stop: rounds not recorded: [^\n]+\n$/);
    expect(existsSync(join(target, "7"))).toBe(false);
  });

  it.each(["symbolic", "hard"])("never appends through a %s link", SLOW, async (kind) => {
    const dir = repo();
    const target = join(dir, "notes");
    writeFileSync(target, "untouched\n");
    mkdirSync(join(dir, ".aletha/evidence/7"), { recursive: true });
    const link = kind === "hard" ? linkSync : symlinkSync;
    link(target, join(dir, ROUNDS));
    const result = await stop(dir, green);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/^hook stop: rounds not recorded: [^\n]+\n$/);
    expect(readFileSync(target, "utf8")).toBe("untouched\n");
  });

  it(
    "a rounds file that cannot be written leaves the verdict and the state as without it",
    SLOW,
    async () => {
      const plain = repo();
      const broken = repo();
      mkdirSync(join(broken, ROUNDS), { recursive: true });
      const expected = await stop(plain, red);
      const actual = await stop(broken, red);
      expect(actual.stdout).toMatch(/^\{"decision":"block"/);
      expect(actual.stdout).toBe(expected.stdout);
      expect(actual.stderr).toMatch(/^hook stop: rounds not recorded: EISDIR[^\n]*\n$/);
      const state = join(broken, STOP_STATE_PATH);
      expect(readFileSync(state, "utf8")).toBe(readFileSync(join(plain, STOP_STATE_PATH), "utf8"));
    },
  );
});
