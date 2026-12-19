import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { advisoryUsageLine, parseUsageFile, parseUsageRecords, sessionUsage } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { recordUsage } from "../hook/index.ts";
import { initScratchGit } from "../testing/index.ts";
import { recordSessions } from "./record.ts";
import type { RecordSessionsOptions } from "./record.ts";
import { claudeProjectDir } from "./sessions.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
const CLAUDE = readFileSync(join(REPO_ROOT, "fixtures/usage/claude-transcript.jsonl"), "utf8");
const OMP = readFileSync(join(REPO_ROOT, "fixtures/usage/omp-session.jsonl"), "utf8");
const BRANCH = "bot/7-probe";
const BUNDLE_USAGE = ".aletha/evidence/7/usage.jsonl";
const NOW = new Date("2026-12-05T12:00:00.000Z");
/** Before any branch of a test exists. */
const LONG_AGO = new Date("2020-01-01T00:00:00.000Z");
/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo, and an
// inherited CLAUDE_CONFIG_DIR at the caller's Claude Code folder.
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && key !== "CLAUDE_CONFIG_DIR" && key !== "ALETHA_HOME",
    ),
  ),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** A copy of `fixtures/hook/repo` (prefix `bot/`) committed on `main`, then `branch` created. */
function repo(branch = BRANCH, policy: Record<string, unknown> = {}): string {
  const dir = temp("aletha-usage-record-");
  cpSync(FIXTURE, dir, { recursive: true });
  const path = join(dir, ".aletha/policy.json");
  const base = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, `${JSON.stringify({ ...base, ...policy })}\n`);
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
  return dir;
}

function write(file: string, text: string, mtime?: Date): string {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mtime !== undefined) utimesSync(file, mtime, mtime);
  return file;
}

/** Where a session ran and when it began; `mtime` sets the file's time. */
interface Run {
  readonly cwd: string;
  readonly start?: Date;
  readonly mtime?: Date;
}

/**
 * A Claude Code transcript of session `id`, kept in the folder of `folder` (default: where it
 * ran) under `config` (default `<home>/.claude`): a first line with `cwd` and `timestamp`, then the
 * fixture.
 */
function claudeSession(home: string, id: string, run: Run, folder = run.cwd, config?: string) {
  const first = { type: "user", cwd: run.cwd, timestamp: (run.start ?? new Date()).toISOString() };
  const file = join(config ?? join(home, ".claude"), "projects", claudeProjectDir(folder));
  return write(join(file, `${id}.jsonl`), `${JSON.stringify(first)}\n${CLAUDE}`, run.mtime);
}

/** The omp fixture as a session that ran in `run.cwd`, in folder `folder` of omp's sessions. */
function ompSession(home: string, folder: string, run: Run): string {
  const [header = "", ...rest] = OMP.split("\n");
  const timestamp = (run.start ?? new Date()).toISOString();
  const session = JSON.stringify({ ...(JSON.parse(header) as object), cwd: run.cwd, timestamp });
  const file = join(home, ".omp/agent/sessions", folder, "2026-12-05T09-00-00-000Z_s-omp.jsonl");
  return write(file, [session, ...rest].join("\n"), run.mtime);
}

function record(root: string, home: string, options: Partial<RecordSessionsOptions> = {}) {
  return recordSessions({ cwd: root, home, env: ENV, now: NOW, ...options });
}

const sessionsOf = (file: string) =>
  parseUsageFile(readFileSync(file, "utf8")).map(({ harness, session }) => `${harness}:${session}`);

describe("mixed usage snapshots", () => {
  const call = {
    schema: 2,
    callId: "12345678-9abc-4def-8123-456789abcdef",
    issue: 7,
    provider: "typesafe",
    at: NOW.toISOString(),
    measurement: "measured",
    model: "jev-1.14.0",
    input: 6,
    output: 1,
  } as const;

  it("a scan after a stop preserves calls and appends only the changed session", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    const file = claudeSession(home, "s-claude", { cwd: root });
    const path = join(root, BUNDLE_USAGE);
    const stdin = JSON.stringify({ session_id: "s-claude", transcript_path: file });
    const ticket = { issue: 7, local: false };
    const stop = () => recordUsage({ harness: "claude", stdin, cwd: root, root, ticket, now: NOW });
    expect(stop()).toBe("");
    appendFileSync(path, advisoryUsageLine(call));
    const before = readFileSync(path, "utf8");
    expect(stop()).toBe("");
    expect(record(root, home)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(readFileSync(path, "utf8")).toBe(before);
    appendFileSync(
      file,
      '\n{"type":"assistant","message":{"id":"msg_9","model":"claude-opus-5-5","usage":{"input_tokens":11}}}\n',
    );
    expect(record(root, home)).toMatchObject({ exitCode: 0, stderr: "" });
    const after = readFileSync(path, "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(after.trimEnd().split("\n")).toHaveLength(3);
    const { sessions, calls } = parseUsageRecords(after, 7);
    expect(calls).toEqual([call]);
    expect(sessions.map((s) => [s.harness, s.session, s.models[0]?.input])).toEqual([
      ["claude", "s-claude", 21],
    ]);
    expect(record(root, home).exitCode).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(after);
  });

  it("a scan refuses another ticket's mixed file without appending", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    ompSession(home, "folder", { cwd: root });
    const before = advisoryUsageLine({ ...call, issue: 8 });
    const path = write(join(root, BUNDLE_USAGE), before);
    const result = record(root, home);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(
      /token usage not recorded: line 1: advisory usage belongs to another ticket\n$/,
    );
    expect(readFileSync(path, "utf8")).toBe(before);
  });
});

describe("aletha usage record", () => {
  it("gets the usage of a session that never stopped into the merged bundle", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    claudeSession(home, "s-claude", { cwd: root });
    ompSession(home, "-elsewhere-named", { cwd: root });

    const output = record(join(root, ".aletha"), home);
    expect(output).toMatchObject({ exitCode: 0, stderr: "" });
    expect(output.stdout).toMatch(
      /^usage record: 2 sessions since .+ read into \.aletha\/evidence\/7\/usage\.jsonl\n$/,
    );

    // ship's evidence commit, then the merge.
    git(root, "add", "-A", "--", ".aletha/evidence/7");
    git(root, "commit", "-q", "-m", "chore(evidence): #7");
    git(root, "switch", "-q", "main");
    git(root, "merge", "-q", "--no-ff", "-m", "merge", BRANCH);
    const at = NOW.toISOString();
    expect(parseUsageFile(git(root, "show", `main:${BUNDLE_USAGE}`))).toEqual([
      {
        schema: 1,
        session: "s-claude",
        harness: "claude",
        at,
        models: sessionUsage("claude", CLAUDE),
      },
      { schema: 1, session: "s-omp", harness: "omp", at, models: sessionUsage("omp", OMP) },
    ]);
  });

  it("leaves out sessions of other work trees and those that began before the branch", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    claudeSession(home, "s-written-long-ago", { cwd: root, start: LONG_AGO, mtime: LONG_AGO });
    claudeSession(home, "s-began-long-ago", { cwd: root, start: LONG_AGO });
    claudeSession(home, "s-other", { cwd: `${root}-other` });
    // `/` and `.` both become `-` in Claude Code's folder name: the transcript's cwd decides.
    claudeSession(home, "s-twin", { cwd: root.replace(/-/g, ".") }, root);
    ompSession(home, "-other", { cwd: `${root}-other` });
    ompSession(home, "-began-long-ago", { cwd: root, start: LONG_AGO });
    claudeSession(home, "s-new", { cwd: root });
    // omp keeps a lock file next to its session folders.
    write(join(home, ".omp/agent/sessions/.project-move.lock"), "");

    expect(record(root, home)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(sessionsOf(join(root, BUNDLE_USAGE))).toEqual(["claude:s-new"]);
  });

  it(
    "appends nothing for a session whose totals equal its last line, as after a stop",
    SLOW,
    () => {
      const root = repo();
      const home = temp("aletha-home-");
      claudeSession(home, "s-claude", { cwd: root });
      record(root, home);
      const first = readFileSync(join(root, BUNDLE_USAGE), "utf8");

      expect(record(root, home).exitCode).toBe(0);
      expect(readFileSync(join(root, BUNDLE_USAGE), "utf8")).toBe(first);
    },
  );

  it("with --since, reads sessions that began since that time", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    claudeSession(home, "s-old", { cwd: root, start: LONG_AGO, mtime: LONG_AGO });

    const since = new Date("2019-12-31T00:00:00.000Z");
    expect(record(root, home, { since }).stdout).toContain(
      "1 session since 2019-12-31T00:00:00.000Z",
    );
    expect(sessionsOf(join(root, BUNDLE_USAGE))).toEqual(["claude:s-old"]);
  });

  it("reads Claude Code's transcripts under CLAUDE_CONFIG_DIR when it is set", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    const config = temp("aletha-claude-config-");
    claudeSession(home, "s-default-folder", { cwd: root });
    claudeSession(home, "s-config", { cwd: root }, root, config);

    const env = { ...ENV, CLAUDE_CONFIG_DIR: config };
    expect(record(root, home, { env }).exitCode).toBe(0);
    expect(sessionsOf(join(root, BUNDLE_USAGE))).toEqual(["claude:s-config"]);
  });

  it("names Claude Code's folder as Claude Code does, a long one cut with a hash", () => {
    expect(claudeProjectDir("/Users/me/my.repo")).toBe("-Users-me-my-repo");
    const long = `/work/${"a".repeat(250)}`;
    expect(claudeProjectDir(long)).toBe(`-work-${"a".repeat(194)}-58fult`);
  });

  it("with a local policy, writes the local usage file and nothing in the bundle", SLOW, () => {
    const root = repo(BRANCH, { usage: "local" });
    const home = temp("aletha-home-");
    claudeSession(home, "s-claude", { cwd: root });

    expect(record(root, home).exitCode).toBe(0);
    expect(sessionsOf(join(root, ".aletha/.cache/usage/7.jsonl"))).toEqual(["claude:s-claude"]);
    expect(existsSync(join(root, BUNDLE_USAGE))).toBe(false);
  });

  it(
    "local folder: reads the policy there and writes the usage file there, the work tree clean",
    SLOW,
    () => {
      const root = repo();
      const home = temp("aletha-home-");
      const hash = createHash("sha256").update(join(root, ".git")).digest("hex").slice(0, 8);
      const folder = join(home, ".aletha", `${basename(root)}-${hash}`);
      mkdirSync(folder, { recursive: true });
      renameSync(join(root, ".aletha"), join(folder, ".aletha"));
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "no Aletha files");
      claudeSession(home, "s-claude", { cwd: root });

      const output = record(root, home, { since: LONG_AGO });
      expect(output).toMatchObject({ exitCode: 0, stderr: "" });
      expect(output.stdout).toContain(` read into ${join(folder, BUNDLE_USAGE)}\n`);
      expect(sessionsOf(join(folder, BUNDLE_USAGE))).toEqual(["claude:s-claude"]);
      expect(git(root, "status", "--porcelain")).toBe("");
    },
  );

  it("warns and exits 1 when it finds no session, 0 with --allow-none", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");

    const none = record(root, home);
    expect(none.exitCode).toBe(1);
    expect(none.stderr).toMatch(/^usage record: no session of .+ since .+\n$/);
    const allowed = record(root, home, { allowNone: true });
    expect(allowed).toMatchObject({ exitCode: 0, stderr: none.stderr });
  });

  it("skips a session file that vanished after the listing, with a note", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    const kept = claudeSession(home, "s-claude", { cwd: root });
    symlinkSync(join(home, "gone.jsonl"), join(dirname(kept), "s-gone.jsonl"));

    const output = record(root, home);
    expect(output.exitCode).toBe(0);
    expect(output.stderr).toMatch(/^usage record: skipped .+s-gone\.jsonl: ENOENT/);
    expect(sessionsOf(join(root, BUNDLE_USAGE))).toEqual(["claude:s-claude"]);
  });

  it("names a session file it cannot record, exit 1", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    claudeSession(home, "s-claude", { cwd: root });
    write(join(root, BUNDLE_USAGE), "not json\n");

    const output = record(root, home);
    expect(output.exitCode).toBe(1);
    expect(output.stderr).toMatch(
      /^usage record: .+s-claude\.jsonl: token usage not recorded: line 1: /,
    );
  });
});

describe("aletha usage record refuses and records nothing", () => {
  /** A ticket branch with one session of it, refused for the cause `setup` creates. */
  function refused(setup: (root: string) => void, branch = BRANCH) {
    const root = repo(branch);
    const home = temp("aletha-home-");
    claudeSession(home, "s-claude", { cwd: root });
    setup(root);
    const output = record(root, home);
    expect(existsSync(join(root, BUNDLE_USAGE))).toBe(false);
    return output;
  }

  it("off a ticket branch", SLOW, () => {
    expect(refused(() => undefined, "main")).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "usage record: main is no ticket branch (bot/<N>-…)\n",
    });
  });

  it("without a reflog to date the branch", SLOW, () => {
    const output = refused((root) => {
      rmSync(join(root, ".git/logs/refs/heads", BRANCH));
    });
    expect(output).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `usage record: branch ${BRANCH} has no reflog to date its creation; pass --since\n`,
    });
  });

  it("without a policy", SLOW, () => {
    const output = refused((root) => {
      rmSync(join(root, ".aletha/policy.json"));
    });
    expect(output).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "usage record: .aletha/policy.json is missing\n",
    });
  });

  it("with a policy it cannot use", SLOW, () => {
    const output = refused((root) => {
      writeFileSync(join(root, ".aletha/policy.json"), "{}\n");
    });
    expect(output.exitCode).toBe(1);
    expect(output.stderr).toMatch(/^usage record: \.aletha\/policy\.json cannot be used: .+\n$/);
  });
});
