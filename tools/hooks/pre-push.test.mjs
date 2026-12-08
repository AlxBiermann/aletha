import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";

// `.githooks/pre-push` in a scratch repository whose `tools/gate/launch.mjs` is a stand-in that
// says it ran and exits 7: no network, no remote, `origin/main` is a ref set by hand.
const ZERO = "0".repeat(40);
const GATE_RAN = "gate ran\n";
const MAIN_BLOCKED =
  "pre-push: pushing to main is blocked. Finish ticket work with: node tools/ticket.mjs ship\n";

describe(".githooks/pre-push on a tag push", () => {
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** Runs `command` with `args` in the scratch repo with only PATH, HOME and GIT_CONFIG_NOSYSTEM set. */
  function run(command, args, input = "") {
    const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" };
    const result = spawnSync(command, args, { cwd: root, env, input, encoding: "utf8" });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  /** `git <args>` in the scratch repo; its trimmed stdout. */
  function git(...args) {
    const result = run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  }

  /**
   * A repository with the hook, the gate stand-in, a commit `onMain` that `origin/main` points
   * at, and a commit `outside` on top of it that `origin/main` does not hold.
   */
  function scratch() {
    root = realpathSync(mkdtempSync(join(tmpdir(), "aletha-pre-push-")));
    mkdirSync(join(root, ".githooks"));
    copyFileSync(join(ROOT, ".githooks/pre-push"), join(root, ".githooks/pre-push"));
    mkdirSync(join(root, "tools/gate"), { recursive: true });
    writeFileSync(
      join(root, "tools/gate/launch.mjs"),
      `process.stdout.write(${JSON.stringify(GATE_RAN)}); process.exit(7);\n`,
    );
    git("init", "-q", "-b", "work");
    git("commit", "-q", "--allow-empty", "-m", "on main");
    const onMain = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/main", onMain);
    git("commit", "-q", "--allow-empty", "-m", "outside main");
    const outside = git("rev-parse", "HEAD");
    return { onMain, outside };
  }

  const line = (localRef, sha, remoteRef) => `${localRef} ${sha} ${remoteRef} ${ZERO}\n`;
  const tag = (name, sha) => line(`refs/tags/${name}`, sha, `refs/tags/${name}`);
  const prePush = (input) =>
    run("sh", [".githooks/pre-push", "origin", "https://github.com/o/r.git"], input);
  const gateRan = { status: 7, stdout: GATE_RAN, stderr: "" };
  const noGate = { status: 0, stdout: "", stderr: "" };

  it("runs no gate for a tag on a commit already on origin/main, lightweight or annotated", () => {
    const { onMain } = scratch();
    expect(prePush(tag("v0.1.0", onMain))).toEqual(noGate);
    git("tag", "-a", "-m", "release", "v0.1.1", onMain);
    const annotated = git("rev-parse", "refs/tags/v0.1.1");
    expect(annotated).not.toBe(onMain);
    expect(prePush(tag("v0.1.1", annotated))).toEqual(noGate);
    // The tip of origin/main and a commit below it are both on main.
    git("commit", "-q", "--allow-empty", "-m", "next on main");
    git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD"));
    expect(prePush(tag("v0.1.0", onMain) + tag("v0.1.2", git("rev-parse", "HEAD")))).toEqual(
      noGate,
    );
  });

  it("runs the gate for a tag on a commit outside origin/main, or with no origin/main", () => {
    const { onMain, outside } = scratch();
    expect(prePush(tag("v0.2.0", outside))).toEqual(gateRan);
    expect(prePush(tag("v0.1.0", onMain) + tag("v0.2.0", outside))).toEqual(gateRan);
    git("update-ref", "-d", "refs/remotes/origin/main");
    expect(prePush(tag("v0.1.0", onMain))).toEqual(gateRan);
  });

  it("runs the gate for a branch push next to a tag, even of a commit on origin/main", () => {
    const { onMain } = scratch();
    const branch = line("refs/heads/work", onMain, "refs/heads/work");
    expect(prePush(branch)).toEqual(gateRan);
    expect(prePush(tag("v0.1.0", onMain) + branch)).toEqual(gateRan);
  });

  it("refuses a push to main before any gate runs, a tag on main next to it included", () => {
    const { onMain } = scratch();
    const toMain = line("refs/heads/work", onMain, "refs/heads/main");
    expect(prePush(toMain)).toEqual({ status: 1, stdout: "", stderr: MAIN_BLOCKED });
    expect(prePush(tag("v0.1.0", onMain) + toMain)).toEqual({
      status: 1,
      stdout: "",
      stderr: MAIN_BLOCKED,
    });
  });

  it("runs no gate when a tag is deleted", () => {
    scratch();
    expect(prePush(`(delete) ${ZERO} refs/tags/v0.1.0 ${"2".repeat(40)}\n`)).toEqual(noGate);
  });
});
