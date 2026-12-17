import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { STOP_STATE_PATH, blockedMarkerPath, evidenceRoundsPath } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { CODECS, HARNESSES } from "./codecs.ts";
import type { Harness } from "./codecs.ts";
import { stopHook } from "./stop.ts";

// `aletha hook stop --local` (#926, docs/architecture/local-mode.md): wired at user level, it gates
// only a repository whose state root is its local folder and lets every other session end silently.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
/** Every test here runs git, most also the gate's checks, as child processes. */
const SPAWNS = { timeout: 60_000 };

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-hook-local-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** The environment without inherited `GIT_*` variables, user git config, an `ALETHA_HOME` or a judge. */
const DROPPED = ["ALETHA_HOME", "ALETHA_GATE_JUDGE", "ALETHA_GATE_ROOT", "ALETHA_EVIDENCE_RUN"];
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && !DROPPED.includes(key),
    ),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** Every file under `dir`, relative, sorted: what a silent hook must leave as it was. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

interface LocalRepo {
  /** The work tree's top level: `fixtures/hook/repo` without its `.aletha/`, no remote. */
  readonly tree: string;
  /** Its local folder: the fixture's policy with `base: refs/heads/main`, `gate.json` = `config`. */
  readonly folder: string;
  readonly env: NodeJS.ProcessEnv;
}

/** A git work tree `app` (committed on `main`, then `branch`) whose `.aletha/` is in its local folder. */
function localRepo(name: string, config: string, branch = "bot/7-probe"): LocalRepo {
  const tree = join(SCRATCH, name, "app");
  cpSync(FIXTURE, tree, { recursive: true });
  const home = join(SCRATCH, name, "home");
  const hash = createHash("sha256").update(join(tree, ".git")).digest("hex").slice(0, 8);
  const folder = join(home, `app-${hash}`);
  mkdirSync(folder, { recursive: true });
  renameSync(join(tree, ".aletha"), join(folder, ".aletha"));
  const policyPath = join(folder, ".aletha/policy.json");
  const policy = JSON.parse(readFileSync(policyPath, "utf8")) as object;
  writeFileSync(policyPath, JSON.stringify({ ...policy, base: "refs/heads/main" }));
  cpSync(join(tree, config), join(folder, ".aletha/gate.json"));
  initScratchGit({ cwd: tree, env: ENV, quiet: true, branch: "main" });
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "base");
  if (branch !== "main") git(tree, "switch", "-q", "-c", branch);
  return { tree, folder, env: { ...ENV, ALETHA_HOME: home } };
}

/** A fresh stop as each harness reads it. */
const FRESH = '{"stop_hook_active":false,"loop_count":0}';

function stop(harness: Harness, cwd: string, env: NodeJS.ProcessEnv, stdin = FRESH) {
  return stopHook({ harness, stdin, cwd, env, local: true });
}

describe("hook stop --local: a repository with a local folder", SPAWNS, () => {
  for (const harness of HARNESSES) {
    it(`${harness}: local folder: a red row on a task branch blocks, the state, rounds and marker in the local folder`, async () => {
      const { tree, folder, env } = localRepo(`red-${harness}`, "red.json");
      const allow = CODECS[harness].render({ block: false });
      const out = await stop(harness, tree, env);
      expect(out.stderr).toBe("");
      expect(out.stdout).not.toBe(allow);
      expect(out.stdout).toContain("always-red");
      // The default next step names the marker where the hook looks for it.
      expect(out.stdout).toContain(join(folder, blockedMarkerPath(7)));
      expect(JSON.parse(readFileSync(join(folder, STOP_STATE_PATH), "utf8"))).toMatchObject({
        blocks: 1,
      });
      expect(existsSync(join(folder, evidenceRoundsPath(7)))).toBe(true);
      expect(git(tree, "status", "--porcelain")).toBe("");
      writeFileSync(join(folder, blockedMarkerPath(7)), "");
      expect(await stop(harness, tree, env)).toEqual({ stdout: allow, stderr: "" });
      expect(git(tree, "status", "--porcelain")).toBe("");
    });

    it(`${harness}: local folder: main, no ticket branch, and a green row of the local folder on a ticket branch let the session end`, async () => {
      const { tree, folder, env } = localRepo(`base-${harness}`, "red.json", "main");
      const allow = CODECS[harness].render({ block: false });
      expect(await stop(harness, tree, env)).toEqual({ stdout: allow, stderr: "" });
      git(tree, "switch", "-q", "-c", "bot/7-probe");
      cpSync(join(tree, "green.json"), join(folder, ".aletha/gate.json"));
      expect(await stop(harness, tree, env)).toEqual({ stdout: allow, stderr: "" });
      expect(existsSync(join(folder, STOP_STATE_PATH))).toBe(false);
      expect(git(tree, "status", "--porcelain")).toBe("");
    });
  }

  it("local folder: an invalid policy there blocks, naming its path in the local folder", async () => {
    const { tree, folder, env } = localRepo("bad-policy", "red.json");
    writeFileSync(join(folder, ".aletha/policy.json"), "{}");
    const out = await stop("claude", tree, env);
    expect(out.stdout).toContain(
      `hook stop: ${join(folder, ".aletha/policy.json")} cannot be used`,
    );
    expect(git(tree, "status", "--porcelain")).toBe("");
  });

  it("local folder: a relative ALETHA_HOME lets the session end with a note, writing nothing", async () => {
    const { tree, env } = localRepo("relative-home", "red.json");
    const out = await stop("claude", tree, { ...env, ALETHA_HOME: "relative/home" });
    expect(out.stdout).toBe("");
    expect(out.stderr).toMatch(/^hook stop: ALETHA_HOME must be an absolute path.*ungated\n$/);
    expect(git(tree, "status", "--porcelain")).toBe("");
  });
});

describe("hook stop --local: every other session", SPAWNS, () => {
  for (const harness of HARNESSES) {
    it(`${harness}: lets the session end silently outside git, in a work tree with tracked Aletha files and without a local folder`, async () => {
      const allow = CODECS[harness].render({ block: false });
      const home = join(SCRATCH, `silent-${harness}`, "home");
      const env = { ...ENV, ALETHA_HOME: home };

      const outside = join(SCRATCH, `silent-${harness}`, "outside");
      mkdirSync(outside, { recursive: true });
      expect(await stop(harness, outside, env)).toEqual({ stdout: allow, stderr: "" });
      expect(filesUnder(outside)).toEqual([]);

      // Tracked: on a task branch with a red config, the project-level hook would block.
      const tracked = join(SCRATCH, `silent-${harness}`, "tracked");
      cpSync(FIXTURE, tracked, { recursive: true });
      cpSync(join(tracked, "red.json"), join(tracked, ".aletha/gate.json"));
      initScratchGit({ cwd: tracked, env: ENV, quiet: true, branch: "main" });
      git(tracked, "add", "-A");
      git(tracked, "commit", "-q", "-m", "base");
      git(tracked, "switch", "-q", "-c", "bot/7-probe");
      expect(await stop(harness, tracked, env)).toEqual({ stdout: allow, stderr: "" });
      expect(git(tracked, "status", "--porcelain")).toBe("");

      // No local folder: a repository without Aletha files and an empty ALETHA_HOME.
      const bare = join(SCRATCH, `silent-${harness}`, "bare");
      mkdirSync(bare, { recursive: true });
      writeFileSync(join(bare, "README.md"), "app\n");
      initScratchGit({ cwd: bare, env: ENV, quiet: true, branch: "main" });
      git(bare, "add", "-A");
      git(bare, "commit", "-q", "-m", "base");
      git(bare, "switch", "-q", "-c", "bot/7-probe");
      expect(await stop(harness, bare, env)).toEqual({ stdout: allow, stderr: "" });
      expect(git(bare, "status", "--porcelain")).toBe("");
      expect(existsSync(home)).toBe(false);
    });
  }

  it("lets the session end silently on an aborted stop outside a local repository, writing no state", async () => {
    const outside = join(SCRATCH, "aborted", "outside");
    mkdirSync(outside, { recursive: true });
    const aborted = JSON.stringify({ status: "aborted" });
    const out = await stopHook({
      harness: "cursor",
      stdin: aborted,
      cwd: outside,
      env: { ...ENV, ALETHA_HOME: join(SCRATCH, "aborted", "home") },
      local: true,
    });
    expect(out).toEqual({ stdout: CODECS.cursor.render({ block: false }), stderr: "" });
    expect(filesUnder(outside)).toEqual([]);
  });
});

describe("hook stop --local: the command", SPAWNS, () => {
  function cli(args: string[], cwd: string, env: NodeJS.ProcessEnv) {
    return spawnSync(process.execPath, [BIN, "hook", "stop", ...args], {
      cwd,
      input: FRESH,
      encoding: "utf8",
      env,
    });
  }

  it("local folder: blocks a red task branch through the command and refuses --config with --local", () => {
    const { tree, folder, env } = localRepo("command", "red.json");
    const blocked = cli(["--harness", "claude", "--local"], tree, env);
    expect(blocked.status).toBe(0);
    expect(blocked.stdout).toMatch(/^\{"decision":"block","reason":".*always-red/);
    expect(existsSync(join(folder, STOP_STATE_PATH))).toBe(true);
    const clash = cli(["--harness", "claude", "--local", "--config", "red.json"], tree, env);
    expect(clash.status).toBe(1);
    expect(clash.stderr).toContain("option '--local' cannot be used with option '--config <path>'");
  });
});
