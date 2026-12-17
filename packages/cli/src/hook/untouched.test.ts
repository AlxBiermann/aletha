import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { STOP_STATE_PATH } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { startHook } from "./start.ts";
import { stopHook } from "./stop.ts";
import type { GateRunner } from "./stop.ts";

// #732: a session whose work tree is unchanged since its recorded start (`aletha hook start`)
// stops on a red ticket branch without the gate; every other session is gated as before.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
const TRANSCRIPT = join(REPO_ROOT, "fixtures/usage/claude-transcript.jsonl");
const USAGE = ".aletha/evidence/7/usage.jsonl";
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

const NOTE =
  "hook stop: this session changed nothing in the work tree since it started, so the gate of #7 " +
  "is left to the session working on it; the stop goes through.\n";
/** The loop guard's state as the session working on the ticket left it. */
const OTHER_STATE = '{"session":"worker","hash":"abc","blocks":2,"handoff":false}\n';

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
  const dir = mkdtempSync(join(tmpdir(), "aletha-untouched-"));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "switch", "-q", "-c", "bot/7-probe");
  return dir;
}

/** A gate runner that is red and counts its runs. */
function redGate() {
  const gate = { runs: 0 };
  const runner: GateRunner = () => {
    gate.runs += 1;
    return Promise.resolve({ report: "✖ x\n\ngate: RED (x)", green: false, red: ["x"] });
  };
  return { gate, runner };
}

const stdinOf = (session: string | null, file = "transcript_path") =>
  JSON.stringify({
    ...(session === null ? {} : { session_id: session }),
    [file]: TRANSCRIPT,
    stop_hook_active: false,
  });

function start(dir: string, session: string, harness: "claude" | "omp" = "claude") {
  expect(startHook({ harness, stdin: `{"session_id":"${session}"}`, cwd: dir, env: ENV })).toEqual({
    stdout: "",
    stderr: "",
  });
}

/** A stop's output, how often the gate ran, and the loop guard's state after it. */
interface Stopped {
  readonly stdout: string;
  readonly stderr: string;
  readonly runs: number;
  readonly state: string;
}

/** The stop of `session` (none: no session id) as `harness` sends it, with the loop guard's state of another session saved first. */
async function stop(
  dir: string,
  session: string | null,
  harness: "claude" | "omp" = "claude",
): Promise<Stopped> {
  const state = join(dir, STOP_STATE_PATH);
  mkdirSync(dirname(state), { recursive: true });
  writeFileSync(state, OTHER_STATE);
  const { gate, runner } = redGate();
  const file = harness === "omp" ? "session_file" : "transcript_path";
  const stdin = stdinOf(session, file);
  const output = await stopHook({ harness, stdin, cwd: dir, env: ENV }, runner);
  return { ...output, runs: gate.runs, state: readFileSync(state, "utf8") };
}

/** Expects a stop let through untouched: the note, no gate, the state as it was, no usage line. */
function expectUntouched(result: Stopped, dir: string, stdout: string) {
  expect(result).toEqual({ stdout, stderr: NOTE, runs: 0, state: OTHER_STATE });
  expect(existsSync(join(dir, USAGE))).toBe(false);
}

/** Expects a stop gated as before: the red gate ran and blocked, the round counted, usage recorded. */
function expectGated(result: Stopped, dir: string) {
  expect(result.runs).toBe(1);
  expect(result.stdout).toMatch(/^\{"decision":"block","reason":"✖ x\\n\\ngate: RED \(x\)\\n\\n/);
  expect(result.stderr).toBe("");
  expect(result.state).not.toBe(OTHER_STATE);
  expect(readFileSync(join(dir, USAGE), "utf8").split("\n").filter(Boolean)).toHaveLength(1);
}

describe("hook stop: a session that changed nothing since its start", () => {
  it(
    "allows a claude session with an unchanged work tree on a red ticket branch, the gate not run",
    SLOW,
    async () => {
      const dir = repo();
      writeFileSync(join(dir, "dirty.txt"), "left by the working session\n");
      start(dir, "asker");
      expectUntouched(await stop(dir, "asker"), dir, "");
      expectUntouched(await stop(dir, "asker"), dir, "");
    },
  );

  it("allows an omp session with an unchanged work tree in omp's format", SLOW, async () => {
    const dir = repo();
    start(dir, "asker", "omp");
    expectUntouched(await stop(dir, "asker", "omp"), dir, '{"block":false}\n');
  });

  it("allows a session that changed a file and changed it back", SLOW, async () => {
    const dir = repo();
    start(dir, "asker");
    const file = join(dir, "red.json");
    const before = readFileSync(file);
    writeFileSync(file, "changed\n");
    writeFileSync(file, before);
    expectUntouched(await stop(dir, "asker"), dir, "");
  });

  it.each([
    ["usage local", "local"],
    ["usage committed in the bundle", "commit"],
  ])(
    "allows it after another session's judged stop wrote its lines (%s)",
    SLOW,
    async (_label, usage) => {
      const dir = repo();
      const policyPath = join(dir, ".aletha/policy.json");
      const policy = JSON.parse(readFileSync(policyPath, "utf8")) as Record<string, unknown>;
      writeFileSync(policyPath, JSON.stringify({ ...policy, usage }));
      start(dir, "asker");
      const stdin = stdinOf("worker");
      await stopHook({ harness: "claude", stdin, cwd: dir, env: ENV }, redGate().runner);
      const rounds = readFileSync(join(dir, ".aletha/evidence/7/rounds.jsonl"), "utf8");
      expect(rounds.split("\n").filter(Boolean)).toHaveLength(1);
      expect(existsSync(join(dir, USAGE))).toBe(usage === "commit");
      const asked = await stop(dir, "asker");
      expect(asked).toEqual({ stdout: "", stderr: NOTE, runs: 0, state: OTHER_STATE });
    },
  );
});

describe("hook stop: a session that changed the work tree or cannot show it did not", () => {
  it("gates a session that wrote a file through the shell after its start", SLOW, async () => {
    const dir = repo();
    start(dir, "worker");
    spawnSync("sh", ["-c", "echo new > made.txt"], { cwd: dir, env: ENV });
    expectGated(await stop(dir, "worker"), dir);
  });

  it("gates a session that committed after its start, its tree clean again", SLOW, async () => {
    const dir = repo();
    writeFileSync(join(dir, "made.txt"), "new\n");
    start(dir, "worker");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "work");
    expectGated(await stop(dir, "worker"), dir);
  });

  it("gates a session that switched to another branch of the ticket", SLOW, async () => {
    const dir = repo();
    start(dir, "worker");
    git(dir, "switch", "-q", "-c", "bot/7-other");
    expectGated(await stop(dir, "worker"), dir);
  });

  it("gates a session without a start record", SLOW, async () => {
    const dir = repo();
    start(dir, "someone-else");
    expectGated(await stop(dir, "worker"), dir);
  });

  it("gates a session whose record is another session's or invalid", SLOW, async () => {
    for (const content of ["other", "not json\n", '{"session":"worker","fingerprint":"x"}\n']) {
      const dir = repo();
      start(dir, "other");
      const path = (id: string) =>
        join(
          dir,
          ".aletha/.cache/sessions",
          `${createHash("sha256").update(id).digest("hex")}.json`,
        );
      const text = content === "other" ? readFileSync(path("other"), "utf8") : content;
      writeFileSync(path("worker"), text);
      expectGated(await stop(dir, "worker"), dir);
    }
  });

  it("gates a stop that sends no session id", SLOW, async () => {
    const dir = repo();
    start(dir, "worker");
    const result = await stop(dir, null);
    expect(result.runs).toBe(1);
    expect(result.stdout).toMatch(/^\{"decision":"block"/);
    expect(result.state).not.toBe(OTHER_STATE);
  });

  // root reads any file, so the unreadable file below would be read.
  it.skipIf(process.getuid?.() === 0)(
    "gates a session whose fingerprint cannot be taken: a listed file it cannot read",
    SLOW,
    async () => {
      const dir = repo();
      writeFileSync(join(dir, "secret.txt"), "same content\n");
      start(dir, "worker");
      // The mode leaves the fingerprint as it was (no executable bit); only the read fails.
      chmodSync(join(dir, "secret.txt"), 0o000);
      expectGated(await stop(dir, "worker"), dir);
    },
  );
});
