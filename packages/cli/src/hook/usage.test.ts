import { spawnSync } from "node:child_process";
import {
  appendFileSync,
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
import { parseUsageFile } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { stopHook } from "./stop.ts";
import { localUsagePath, recordUsage } from "./usage.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
const CLAUDE = join(REPO_ROOT, "fixtures/usage/claude-transcript.jsonl");
const OMP = join(REPO_ROOT, "fixtures/usage/omp-session.jsonl");
const BUNDLE_USAGE = ".aletha/evidence/7/usage.jsonl";
const NOW = new Date("2026-12-04T12:00:00.000Z");
/** Tests here run git and the gate as child processes. */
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

/** A copy of `fixtures/hook/repo` (prefix `bot/`) committed on `main`, then `branch` checked out. */
function repo(branch = "bot/7-probe", policy: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-usage-"));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  const path = join(dir, ".aletha/policy.json");
  const base = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, `${JSON.stringify({ ...base, ...policy })}\n`);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
  return dir;
}

/** A copy of a session fixture in its own temp folder, so a test can let it grow. */
function sessionFile(fixture: string): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-session-"));
  dirs.push(dir);
  const file = join(dir, "session.jsonl");
  cpSync(fixture, file);
  return file;
}

const claudeStdin = (file: string, session = "s-claude") =>
  JSON.stringify({ session_id: session, transcript_path: file, stop_hook_active: false });
const ompStdin = (file: string) =>
  JSON.stringify({ session_id: "s-omp", session_file: file, stop_hook_active: false });

const lines = (dir: string, path = BUNDLE_USAGE) =>
  readFileSync(join(dir, path), "utf8").split("\n").filter(Boolean);

describe("recordUsage", () => {
  it("appends a Claude Code session's totals per model to the ticket's bundle", () => {
    const dir = repo();
    const stdin = claudeStdin(CLAUDE);
    expect(recordUsage({ harness: "claude", stdin, root: dir, env: ENV, now: NOW })).toBe("");
    expect(parseUsageFile(readFileSync(join(dir, BUNDLE_USAGE), "utf8"))).toEqual([
      {
        schema: 1,
        session: "s-claude",
        harness: "claude",
        at: "2026-12-04T12:00:00.000Z",
        models: [
          {
            model: "claude-opus-5-5",
            input: 10,
            output: 7,
            cacheRead: 100,
            cacheWrite: 40,
            cost: null,
          },
          {
            model: "claude-haiku-4-5",
            input: 3,
            output: 2,
            cacheRead: 0,
            cacheWrite: 0,
            cost: null,
          },
        ],
      },
    ]);
  });

  it("appends a new line only when the session's totals changed; the last line of each session counts", () => {
    const dir = repo();
    const file = sessionFile(CLAUDE);
    const record = (session = "s-claude") =>
      recordUsage({ harness: "claude", stdin: claudeStdin(file, session), root: dir, env: ENV });
    record();
    record();
    expect(lines(dir)).toHaveLength(1);
    appendFileSync(
      file,
      '{"type":"assistant","message":{"id":"msg_9","model":"claude-opus-5-5","usage":{"input_tokens":1,"output_tokens":1}}}\n',
    );
    record();
    record("s-reviewer");
    expect(lines(dir)).toHaveLength(3);
    const sessions = parseUsageFile(readFileSync(join(dir, BUNDLE_USAGE), "utf8"));
    expect(sessions.map(({ session, models }) => [session, models[0]?.input])).toEqual([
      ["s-claude", 11],
      ["s-reviewer", 11],
    ]);
  });

  it("records an omp session from its session_file, with omp's costs", () => {
    const dir = repo();
    expect(recordUsage({ harness: "omp", stdin: ompStdin(OMP), root: dir, env: ENV })).toBe("");
    const [line] = parseUsageFile(readFileSync(join(dir, BUNDLE_USAGE), "utf8"));
    expect(line?.harness).toBe("omp");
    expect(line?.models.map(({ model, cost }) => [model, cost])).toEqual([
      ["claude-opus-5-5", 0.102938],
      ["claude-haiku-4-5", 0.000941],
    ]);
  });

  it('writes to .aletha/.cache/usage/<N>.jsonl instead with "usage": "local" in the policy', () => {
    const dir = repo("bot/7-probe", { usage: "local" });
    recordUsage({ harness: "claude", stdin: claudeStdin(CLAUDE), root: dir, env: ENV });
    expect(localUsagePath(7)).toBe(".aletha/.cache/usage/7.jsonl");
    expect(lines(dir, localUsagePath(7))).toHaveLength(1);
    expect(existsSync(join(dir, BUNDLE_USAGE))).toBe(false);
  });

  it("records nothing off a ticket branch, for Cursor and Codex, or without the session file", () => {
    const main = repo("main");
    expect(
      recordUsage({ harness: "claude", stdin: claudeStdin(CLAUDE), root: main, env: ENV }),
    ).toBe("");
    const dir = repo();
    for (const harness of ["cursor", "codex"] as const) {
      const stdin = JSON.stringify({ session_id: "s", transcript_path: CLAUDE });
      expect(recordUsage({ harness, stdin, root: dir, env: ENV })).toBe("");
    }
    const without = JSON.stringify({ session_id: "s-omp" });
    expect(recordUsage({ harness: "omp", stdin: without, root: dir, env: ENV })).toBe("");
    expect(existsSync(join(main, BUNDLE_USAGE)) || existsSync(join(dir, BUNDLE_USAGE))).toBe(false);
  });

  it("records nothing and says why for a missing session file or a broken usage file", () => {
    const dir = repo();
    const missing = claudeStdin(join(dir, "nope.jsonl"));
    expect(recordUsage({ harness: "claude", stdin: missing, root: dir, env: ENV })).toMatch(
      /^hook stop: token usage not recorded: ENOENT.*nope\.jsonl.*\n$/,
    );
    mkdirSync(dirname(join(dir, BUNDLE_USAGE)), { recursive: true });
    writeFileSync(join(dir, BUNDLE_USAGE), "not json\n");
    const stdin = claudeStdin(CLAUDE);
    expect(recordUsage({ harness: "claude", stdin, root: dir, env: ENV })).toBe(
      "hook stop: token usage not recorded: line 1: not JSON\n",
    );
    expect(lines(dir)).toEqual(["not json"]);
  });
});

describe("stopHook: token usage", () => {
  it(
    "records the usage of a stop on a ticket branch and keeps the verdict when recording fails",
    SLOW,
    async () => {
      const dir = repo();
      const green = { harness: "claude", cwd: dir, env: ENV, config: "green.json" } as const;
      const recorded = await stopHook({ ...green, stdin: claudeStdin(CLAUDE) });
      expect(recorded).toEqual({ stdout: "", stderr: "" });
      expect(lines(dir)).toHaveLength(1);
      const broken = await stopHook({ ...green, stdin: claudeStdin(join(dir, "gone.jsonl")) });
      expect(broken.stdout).toBe("");
      expect(broken.stderr).toMatch(/^hook stop: token usage not recorded: /);
    },
  );
});
