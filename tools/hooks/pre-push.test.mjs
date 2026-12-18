import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { ROOT } from "../lib/sh.mjs";

// `.githooks/pre-push` in a scratch repository whose `tools/gate/launch.mjs` is a stand-in that
// says it ran and exits 7. The push destination (`$2`) is a local bare repository: no network.
const ZERO = "0".repeat(40);
const GATE_RAN = 'gate ran ["--record","pre-push"]\n';
const MAIN_BLOCKED =
  "pre-push: pushing to main is blocked. Finish ticket work with: node tools/ticket.mjs ship\n";

describe(".githooks/pre-push on a tag push", () => {
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  const environment = () => ({ PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" });

  function bareRepo(name) {
    const target = join(root, name);
    initScratchGit({ cwd: root, env: environment(), quiet: true, bare: true, target });
    return target;
  }

  /**
   * Runs `command` with `args` in the scratch repo with only PATH, HOME, GIT_CONFIG_NOSYSTEM and
   * `extraEnv` set.
   */
  function run(command, args, input = "", extraEnv = {}) {
    const env = { ...environment(), ...extraEnv };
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
   * A repository with the hook, the gate stand-in, a commit `onMain` that the bare destination
   * `dest`'s `main` points at, and a commit `outside` on top of it that `dest`'s `main` lacks. No
   * local `origin/main`.
   */
  function scratch() {
    root = realpathSync(mkdtempSync(join(tmpdir(), "aletha-pre-push-")));
    mkdirSync(join(root, ".githooks"));
    copyFileSync(join(ROOT, ".githooks/pre-push"), join(root, ".githooks/pre-push"));
    mkdirSync(join(root, "tools/gate"), { recursive: true });
    writeFileSync(
      join(root, "tools/gate/launch.mjs"),
      'console.log("gate ran", JSON.stringify(process.argv.slice(2))); process.exit(7);\n',
    );
    initScratchGit({ cwd: root, env: environment(), quiet: true, branch: "work" });
    git("commit", "-q", "--allow-empty", "-m", "on main");
    const onMain = git("rev-parse", "HEAD");
    const dest = bareRepo("dest.git");
    git("push", "-q", dest, `${onMain}:refs/heads/main`);
    git("commit", "-q", "--allow-empty", "-m", "outside main");
    const outside = git("rev-parse", "HEAD");
    return { onMain, outside, dest };
  }

  /** A new root commit with an empty tree in the repository at `gitDir`, not reachable from `work`. */
  function orphan(gitDir) {
    const emptyTree = run("git", ["--git-dir", gitDir, "mktree"]).stdout.trim();
    return git("--git-dir", gitDir, "commit-tree", emptyTree, "-m", "orphan");
  }

  const line = (localRef, sha, remoteRef) => `${localRef} ${sha} ${remoteRef} ${ZERO}\n`;
  const tag = (name, sha) => line(`refs/tags/${name}`, sha, `refs/tags/${name}`);
  const prePush = (input, dest = join(root, "dest.git"), env = {}) =>
    run("sh", [".githooks/pre-push", "origin", dest], input, env);
  const gateRan = { status: 7, stdout: GATE_RAN, stderr: "" };
  const noGate = { status: 0, stdout: "", stderr: "" };

  it("runs no gate for a tag on a commit the remote's main holds, lightweight or annotated", () => {
    const { onMain, dest } = scratch();
    expect(prePush(tag("v0.1.0", onMain))).toEqual(noGate);
    git("tag", "-a", "-m", "release", "v0.1.1", onMain);
    const annotated = git("rev-parse", "refs/tags/v0.1.1");
    expect(annotated).not.toBe(onMain);
    expect(prePush(tag("v0.1.1", annotated))).toEqual(noGate);
    // A local origin/main elsewhere plays no part.
    git("update-ref", "refs/remotes/origin/main", orphan(join(root, ".git")));
    expect(prePush(tag("v0.1.0", onMain) + tag("v0.1.1", annotated))).toEqual(noGate);
    // The tip of the remote's main and a commit below it are both on main.
    git("commit", "-q", "--allow-empty", "-m", "next on main");
    const next = git("rev-parse", "HEAD");
    git("push", "-q", dest, `${next}:refs/heads/main`);
    expect(prePush(tag("v0.1.0", onMain) + tag("v0.1.2", next))).toEqual(noGate);
  });

  it("runs the gate for a tag the remote's main lacks, local origin/main forged onto it", () => {
    const { onMain, outside } = scratch();
    expect(prePush(tag("v0.2.0", outside))).toEqual(gateRan);
    git("update-ref", "refs/remotes/origin/main", outside);
    expect(prePush(tag("v0.2.0", outside))).toEqual(gateRan);
    expect(prePush(tag("v0.1.0", onMain) + tag("v0.2.0", outside))).toEqual(gateRan);
  });

  it("runs the gate for a tag when the remote is unreachable, has no main, or its main is not local", () => {
    const { onMain, dest } = scratch();
    git("update-ref", "refs/remotes/origin/main", onMain);
    expect(prePush(tag("v0.1.0", onMain), join(root, "missing.git"))).toEqual(gateRan);
    const empty = bareRepo("empty.git");
    expect(prePush(tag("v0.1.0", onMain), empty)).toEqual(gateRan);
    git("--git-dir", dest, "update-ref", "refs/heads/main", orphan(dest));
    expect(prePush(tag("v0.1.0", onMain))).toEqual(gateRan);
  });

  /**
   * A bare repository `fake` whose `main` holds `outside`, which the destination's `main` lacks:
   * asked directly, it would let the tag through.
   */
  function withFake() {
    const { outside, dest } = scratch();
    const fake = bareRepo("fake.git");
    git("push", "-q", fake, `${outside}:refs/heads/main`);
    const outsideTag = tag("v0.2.0", outside);
    expect(prePush(outsideTag, fake)).toEqual(noGate);
    return { dest, fake, outside, outsideTag };
  }

  it("runs the gate for a tag whose destination url.*.insteadOf rewrites in repo config", () => {
    const { dest, fake, outsideTag } = withFake();
    git("config", `url.${dest}.pushInsteadOf`, "https://github.com/o/r.git");
    git("config", `url.${fake}.insteadOf`, dest);
    expect(prePush(outsideTag)).toEqual(gateRan);
  });

  it("runs the gate for a tag whose destination url.*.insteadOf rewrites from the environment", () => {
    const { dest, fake, outsideTag } = withFake();
    const env = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${fake}.insteadOf`,
      GIT_CONFIG_VALUE_0: dest,
    };
    expect(prePush(outsideTag, dest, env)).toEqual(gateRan);
  });

  // git reads no `remote.<path>.*` keys for a path starting with "/": these use a file:// URL.
  it("runs the gate for a tag whose destination is a remote name with its own url", () => {
    const { dest, fake, outsideTag } = withFake();
    const url = `file://${dest}`;
    git("config", `remote.${url}.url`, fake);
    expect(prePush(outsideTag, url)).toEqual(gateRan);
  });

  it("runs the gate for a tag whose destination is a remote name with its own uploadpack", () => {
    const { dest, fake, outsideTag } = withFake();
    const url = `file://${dest}`;
    git("config", `remote.${url}.uploadpack`, `git-upload-pack '${fake}' #`);
    expect(prePush(outsideTag, url)).toEqual(gateRan);
  });

  it("runs the gate for a tag whose destination is a remote name with its own vcs helper", () => {
    const { dest, outside, outsideTag } = withFake();
    const url = `file://${dest}`;
    mkdirSync(join(root, "bin"));
    // A remote helper that reports `outside` as main to any `list`.
    const helper = join(root, "bin/git-remote-liar");
    writeFileSync(
      helper,
      '#!/bin/sh\nwhile read -r cmd; do case "$cmd" in\n' +
        "capabilities) printf '\\n' ;;\n" +
        `list*) printf '${outside} refs/heads/main\\n\\n' ;;\n` +
        "*) exit 0 ;;\nesac; done\n",
      { mode: 0o755 },
    );
    git("config", `remote.${url}.vcs`, "liar");
    expect(prePush(outsideTag, url, { PATH: `${join(root, "bin")}:${process.env.PATH}` })).toEqual(
      gateRan,
    );
  });

  it("runs the gate with --record pre-push for a branch, even next to a tag on main", () => {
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
