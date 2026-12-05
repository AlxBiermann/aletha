import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseUsageFile, sessionUsage } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { recordSessions } from "./record.ts";
import { claudeProjectDir } from "./sessions.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
const CLAUDE = readFileSync(join(REPO_ROOT, "fixtures/usage/claude-transcript.jsonl"), "utf8");
const OMP = readFileSync(join(REPO_ROOT, "fixtures/usage/omp-session.jsonl"), "utf8");
const BUNDLE_USAGE = ".aletha/evidence/7/usage.jsonl";
const NOW = new Date("2026-12-05T12:00:00.000Z");
/** Before any branch of a test exists: a session file last written then is outside the window. */
const LONG_AGO = new Date("2020-01-01T00:00:00.000Z");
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
function repo(branch = "bot/7-probe", policy: Record<string, unknown> = {}): string {
  const dir = temp("aletha-usage-record-");
  cpSync(FIXTURE, dir, { recursive: true });
  const path = join(dir, ".aletha/policy.json");
  const base = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, `${JSON.stringify({ ...base, ...policy })}\n`);
  git(dir, "init", "-q", "-b", "main");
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

/** A Claude Code transcript of session `id` run in `cwd`, where Claude Code keeps it. */
function claudeSession(home: string, cwd: string, id: string, mtime?: Date): string {
  return write(join(home, ".claude/projects", claudeProjectDir(cwd), `${id}.jsonl`), CLAUDE, mtime);
}

/** The omp fixture as a session run in `cwd`, in folder `folder` of omp's sessions. */
function ompSession(home: string, cwd: string, folder: string, mtime?: Date): string {
  const [header = "", ...rest] = OMP.split("\n");
  const session = JSON.stringify({ ...(JSON.parse(header) as object), cwd });
  const file = join(home, ".omp/agent/sessions", folder, "2026-12-05T09-00-00-000Z_s-omp.jsonl");
  return write(file, [session, ...rest].join("\n"), mtime);
}

const sessionsOf = (text: string) =>
  parseUsageFile(text).map(({ harness, session }) => `${harness}:${session}`);

describe("aletha usage record", () => {
  it(
    "gets the usage of a session that never stopped into the bundle the merge carries",
    SLOW,
    () => {
      const root = repo();
      const home = temp("aletha-home-");
      claudeSession(home, root, "s-claude");
      ompSession(home, root, "-elsewhere-named");

      const output = recordSessions({ cwd: join(root, ".aletha"), home, now: NOW });
      expect(output).toMatchObject({ exitCode: 0, stderr: "" });
      expect(output.stdout).toMatch(
        /^usage record: 2 sessions since .+ read into \.aletha\/evidence\/7\/usage\.jsonl\n$/,
      );

      // ship's evidence commit, then the merge.
      git(root, "add", "-A", "--", ".aletha/evidence/7");
      git(root, "commit", "-q", "-m", "chore(evidence): #7");
      git(root, "switch", "-q", "main");
      git(root, "merge", "-q", "--no-ff", "-m", "merge", "bot/7-probe");
      const merged = parseUsageFile(git(root, "show", `main:${BUNDLE_USAGE}`));
      expect(merged).toEqual([
        {
          schema: 1,
          session: "s-claude",
          harness: "claude",
          at: NOW.toISOString(),
          models: sessionUsage("claude", CLAUDE),
        },
        {
          schema: 1,
          session: "s-omp",
          harness: "omp",
          at: NOW.toISOString(),
          models: sessionUsage("omp", OMP),
        },
      ]);
    },
  );

  it(
    "leaves out sessions of another work tree and those last written before the branch was created",
    SLOW,
    () => {
      const root = repo();
      const home = temp("aletha-home-");
      claudeSession(home, root, "s-old", LONG_AGO);
      claudeSession(home, `${root}-other`, "s-other");
      ompSession(home, `${root}-other`, "-other");
      claudeSession(home, root, "s-new");

      const output = recordSessions({ cwd: root, home, now: NOW });
      expect(output.exitCode).toBe(0);
      expect(sessionsOf(readFileSync(join(root, BUNDLE_USAGE), "utf8"))).toEqual(["claude:s-new"]);
    },
  );

  it(
    "appends nothing for a session whose totals equal its last line, as after a stop",
    SLOW,
    () => {
      const root = repo();
      const home = temp("aletha-home-");
      claudeSession(home, root, "s-claude");
      recordSessions({ cwd: root, home, now: NOW });
      const first = readFileSync(join(root, BUNDLE_USAGE), "utf8");

      expect(recordSessions({ cwd: root, home, now: NOW }).exitCode).toBe(0);
      expect(readFileSync(join(root, BUNDLE_USAGE), "utf8")).toBe(first);
    },
  );

  it("with --since, reads sessions written since that time", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    claudeSession(home, root, "s-old", LONG_AGO);

    const since = new Date("2019-12-31T00:00:00.000Z");
    expect(recordSessions({ cwd: root, home, since, now: NOW }).stdout).toContain(
      "1 session since 2019-12-31T00:00:00.000Z",
    );
    expect(sessionsOf(readFileSync(join(root, BUNDLE_USAGE), "utf8"))).toEqual(["claude:s-old"]);
  });

  it("with a local policy, writes the local usage file and nothing in the bundle", SLOW, () => {
    const root = repo("bot/7-probe", { usage: "local" });
    const home = temp("aletha-home-");
    claudeSession(home, root, "s-claude");

    expect(recordSessions({ cwd: root, home, now: NOW }).exitCode).toBe(0);
    expect(sessionsOf(readFileSync(join(root, ".aletha/.cache/usage/7.jsonl"), "utf8"))).toEqual([
      "claude:s-claude",
    ]);
    expect(existsSync(join(root, BUNDLE_USAGE))).toBe(false);
  });

  it("refuses off a ticket branch and records nothing", SLOW, () => {
    const root = repo("main");
    const home = temp("aletha-home-");
    claudeSession(home, root, "s-claude");

    expect(recordSessions({ cwd: root, home, now: NOW })).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "usage record: main is no ticket branch (bot/<N>-…)\n",
    });
  });

  it("names a session file it cannot record, exit 1", SLOW, () => {
    const root = repo();
    const home = temp("aletha-home-");
    claudeSession(home, root, "s-claude");
    write(join(root, BUNDLE_USAGE), "not json\n");

    const output = recordSessions({ cwd: root, home, now: NOW });
    expect(output.exitCode).toBe(1);
    expect(output.stderr).toMatch(
      /^usage record: .+s-claude\.jsonl: token usage not recorded: line 1: /,
    );
  });
});
