import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { workTreeFingerprint } from "./fingerprint.ts";
import { startHook } from "./start.ts";
import type { StartHarness } from "./start.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const SESSIONS = ".aletha/.cache/sessions";
/** Tests here run git and the CLI as child processes. */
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

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-start-"));
  dirs.push(dir);
  return dir;
}

/** A repo on `main` with `a.txt` committed. */
function repo(): string {
  const dir = temp();
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd: dir,
      encoding: "utf8",
      env: ENV,
    });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  };
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  writeFileSync(join(dir, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return dir;
}

function start(cwd: string, stdin: string, harness: StartHarness = "claude") {
  return startHook({ harness, stdin, cwd, env: ENV });
}

/** The record file of `session` under the work tree `dir`. */
function recordFile(dir: string, session: string): string {
  const name = createHash("sha256").update(session).digest("hex");
  return join(dir, SESSIONS, `${name}.json`);
}

function recordOf(dir: string, session: string): unknown {
  return JSON.parse(readFileSync(recordFile(dir, session), "utf8"));
}

const claudeStart = (session: string, source = "startup") =>
  JSON.stringify({ session_id: session, source, hook_event_name: "SessionStart" });

describe("hook start: records the first start of a session", () => {
  it("writes the session's record with the work tree's fingerprint, silently", SLOW, () => {
    const dir = repo();
    appendFileSync(join(dir, "a.txt"), "two\n");
    const fingerprint = workTreeFingerprint(dir, ENV);
    expect(start(dir, claudeStart("s-1"))).toEqual({ stdout: "", stderr: "" });
    expect(recordOf(dir, "s-1")).toEqual({ session: "s-1", fingerprint });
  });

  it("keeps the first record when the same session starts again after a change", SLOW, () => {
    const dir = repo();
    start(dir, claudeStart("s-1"));
    const first = readFileSync(recordFile(dir, "s-1"), "utf8");
    appendFileSync(join(dir, "a.txt"), "edited by the session\n");
    for (const source of ["resume", "compact", "clear"]) {
      expect(start(dir, claudeStart("s-1", source))).toEqual({ stdout: "", stderr: "" });
    }
    expect(start(dir, '{"session_id":"s-1"}', "omp")).toEqual({ stdout: "", stderr: "" });
    expect(readFileSync(recordFile(dir, "s-1"), "utf8")).toBe(first);
  });

  it("gives another session its own record, and omp's input is read alike", SLOW, () => {
    const dir = repo();
    start(dir, claudeStart("s-1"));
    appendFileSync(join(dir, "a.txt"), "two\n");
    expect(start(dir, '{"session_id":"omp/2026 12:08"}', "omp").stderr).toBe("");
    expect(recordOf(dir, "omp/2026 12:08")).toEqual({
      session: "omp/2026 12:08",
      fingerprint: workTreeFingerprint(dir, ENV),
    });
    expect(readdirSync(join(dir, SESSIONS))).toHaveLength(2);
  });

  it("writes under the work tree's top level when started in a subdirectory", SLOW, () => {
    const dir = repo();
    mkdirSync(join(dir, "sub"));
    start(join(dir, "sub"), claudeStart("s-1"));
    expect(existsSync(recordFile(dir, "s-1"))).toBe(true);
  });

  it("replaces a record that is invalid or another session's", SLOW, () => {
    const dir = repo();
    mkdirSync(join(dir, SESSIONS), { recursive: true });
    writeFileSync(recordFile(dir, "s-1"), "not json");
    writeFileSync(
      recordFile(dir, "s-2"),
      JSON.stringify({ session: "s-other", fingerprint: "0".repeat(64) }),
    );
    for (const session of ["s-1", "s-2"]) {
      expect(start(dir, claudeStart(session)).stderr).toBe("");
      expect(recordOf(dir, session)).toEqual({
        session,
        fingerprint: workTreeFingerprint(dir, ENV),
      });
    }
  });
});

describe("hook start: records nothing and says why", () => {
  it("without a session id: empty, not JSON, or not a non-empty string", SLOW, () => {
    const dir = repo();
    for (const stdin of ["", "not json", "[]", '{"session_id":""}', '{"session_id":7}']) {
      expect(start(dir, stdin)).toEqual({
        stdout: "",
        stderr: "hook start: stdin names no session_id; nothing recorded\n",
      });
    }
    expect(existsSync(join(dir, SESSIONS))).toBe(false);
  });

  it("outside a git work tree", SLOW, () => {
    const dir = temp();
    expect(start(dir, claudeStart("s-1"))).toEqual({
      stdout: "",
      stderr: "hook start: the working directory is not in a git work tree; nothing recorded\n",
    });
    expect(existsSync(join(dir, ".aletha"))).toBe(false);
  });

  it("when the record cannot be written", SLOW, () => {
    const dir = repo();
    mkdirSync(join(dir, ".aletha/.cache"), { recursive: true });
    writeFileSync(join(dir, SESSIONS), "a file where the directory goes");
    const { stdout, stderr } = start(dir, claudeStart("s-1"));
    expect(stdout).toBe("");
    expect(stderr).toMatch(
      /^hook start: cannot write \.aletha\/\.cache\/sessions\/[0-9a-f]{64}\.json \((EEXIST|ENOTDIR)\); nothing recorded\n$/,
    );
  });

  it("when the sessions folder or one above it is a symlink, writing nothing outside", SLOW, () => {
    const dir = repo();
    const outside = temp();
    mkdirSync(join(dir, ".aletha"));
    symlinkSync(outside, join(dir, ".aletha/.cache"));
    expect(start(dir, claudeStart("s-1"))).toEqual({
      stdout: "",
      stderr: "hook start: .aletha/.cache is a symlink; nothing recorded\n",
    });
    expect(readdirSync(outside)).toEqual([]);
  });

  // root reads any file, so the unreadable file below would be read.
  it.skipIf(process.getuid?.() === 0)(
    "when a listed file cannot be read, naming the error code without its path",
    SLOW,
    () => {
      const dir = repo();
      writeFileSync(join(dir, "secret.txt"), "x\n");
      chmodSync(join(dir, "secret.txt"), 0o000);
      expect(start(dir, claudeStart("s-1"))).toEqual({
        stdout: "",
        stderr: "hook start: EACCES; nothing recorded\n",
      });
    },
  );

  it("from the CLI: exit 0 and empty stdout, recorded or not", SLOW, () => {
    const dir = repo();
    const run = (args: string[], input: string) =>
      spawnSync(process.execPath, [BIN, "hook", "start", ...args], {
        cwd: dir,
        input,
        encoding: "utf8",
        env: ENV,
      });
    const recorded = run(["--harness", "claude"], claudeStart("s-cli"));
    expect([recorded.status, recorded.stdout, recorded.stderr]).toEqual([0, "", ""]);
    expect(existsSync(recordFile(dir, "s-cli"))).toBe(true);
    const none = run(["--harness", "omp"], "{}");
    expect([none.status, none.stdout]).toEqual([0, ""]);
    expect(none.stderr).toBe("hook start: stdin names no session_id; nothing recorded\n");
    const unknown = run(["--harness", "cursor"], claudeStart("s-cli"));
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toMatch(/Allowed choices are claude, omp\./);
  });
});
