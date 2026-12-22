// `shipWait` and `syncBranch` (#157) against a stub `gh` and real git: a bare `origin`, the ship's
// checkout (`local`), a clone that moves `main` (`seed`) and one that plays GitHub's update-branch
// merge (`server`). The clock is fake: no test sleeps. Each test spawns git for a few seconds;
// `vitest.config.ts` gives every test 60 s under load (#200).
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { compileFunction } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureScratchGit, initScratchGit } from "../../fixtures/git/scratch.ts";
import { BASE_REF } from "../lib/bundle.mjs";
import { changeKey, mergeKeepsKey } from "../lib/change-key.mjs";
import { run } from "../lib/sh.mjs";
import { branchFiles } from "../lib/source-hash.mjs";
import { recordedKeys } from "../review.mjs";
import { shipWait, syncBranch } from "./catch-up.mjs";
import { disarmAutoMerge } from "./disarm.mjs";
import { ArmedRefusal, Refusal, gh } from "./github.mjs";
import { ghPermission } from "./identity.mjs";

// The stub `gh` of a test's world, answered in this process: `run("gh", …)` of tools/lib/sh.mjs
// (the one way the ticket tools start `gh`) runs the stub's script here instead of as a Node
// process per call. One test (`ghAsProcess`) keeps `gh` as a process on PATH.
const stub = vi.hoisted(() => ({ bin: null, script: "" }));
vi.mock("../lib/sh.mjs", async (importOriginal) => {
  const actual = await importOriginal();
  const run = (cmd, args, opts) =>
    cmd === "gh" && stub.bin !== null ? ghInProcess(args) : actual.run(cmd, args, opts);
  return { ...actual, run };
});

const stubRequire = createRequire(import.meta.url);
class StubExit extends Error {
  constructor(code) {
    super(`stub gh: exit ${String(code)}`);
    this.code = code;
  }
}

/** The stub's script run for `args`, as `run` reports a child: `{ code, stdout, stderr, out }`. */
function ghInProcess(args) {
  const printed = { stdout: "", stderr: "" };
  const stubProcess = {
    argv: [process.execPath, join(stub.bin, "gh"), ...args],
    stdout: { write: (text) => (printed.stdout += text) },
    stderr: { write: (text) => (printed.stderr += text) },
    exit: (code) => {
      throw new StubExit(code);
    },
  };
  try {
    const script = compileFunction(stub.script, ["require", "process", "__dirname"]);
    script(stubRequire, stubProcess, stub.bin);
  } catch (error) {
    if (!(error instanceof StubExit)) throw error;
    return { code: error.code, ...printed, out: printed.stdout + printed.stderr };
  }
  throw new Error(`stub gh: no exit for ${args.join(" ")}`);
}

/** Puts the installed stub on PATH as an executable and stops answering it in this process. */
function ghAsProcess() {
  const file = join(stub.bin, "gh");
  writeFileSync(file, STUB_GH);
  chmodSync(file, 0o755);
  vi.stubEnv("PATH", `${stub.bin}${delimiter}${process.env.PATH}`);
  stub.bin = null;
}

const REPO = "o/r";
const PR = 12;
const BRANCH = "ticket-12-probe";
const MERGE_PLAN = { path: "merge", arm: true, wait: "all" };

// GitHub as far as `shipWait` sees it: `pr view` computed from the bare origin (behind = main not in
// the head; merged once armed, up to date and green), `update-branch` merging main in the server
// clone, `pr merge --disable-auto`. Every call is logged; an unknown one fails.
const STUB_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const file = path.join(__dirname, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
state.calls.push(args.join(" "));
const flag = (name) => args[args.indexOf(name) + 1];
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const done = (code, out, err) => {
  fs.writeFileSync(file, JSON.stringify(state));
  if (out) process.stdout.write(out + "\\n");
  if (err) process.stderr.write(err + "\\n");
  process.exit(code);
};
const ref = "refs/heads/" + state.branch;
// A failed read (#190): the next \`viewErrors\` views fail; an update arms \`viewErrorsAfterUpdate\`.
if (args[0] === "pr" && args[1] === "view" && state.viewErrors > 0) {
  state.viewErrors -= 1;
  done(1, "", state.viewError);
}
if (args[0] === "pr" && args[1] === "view") {
  const head = git(state.origin, "rev-parse", ref);
  const contained = spawnSync("git", ["merge-base", "--is-ancestor", "refs/heads/main", head], { cwd: state.origin }).status === 0;
  const lagging = state.lagViews > 0;
  if (lagging) state.lagViews -= 1;
  const behind = lagging || !contained;
  if (!state.merged && state.armed && !behind && state.green.includes(head)) state.merged = true;
  const view = {
    state: state.merged ? "MERGED" : "OPEN",
    mergeStateStatus: behind ? (state.staleStatus ?? "BEHIND") : "CLEAN",
    reviewDecision: "APPROVED",
    headRefOid: head,
    autoMergeRequest: state.armed ? { enabledAt: "now" } : null,
  };
  done(0, JSON.stringify(Object.fromEntries(flag("--json").split(",").map((k) => [k, view[k]]))));
}
if (args[0] === "api" && args[1].endsWith("/pulls/" + state.pr + "/update-branch") && flag("-X") === "PUT") {
  if (state.updateError) done(1, '{"message":"refused"}', state.updateError);
  const head = git(state.origin, "rev-parse", ref);
  if (flag("-f") !== "expected_head_sha=" + head) {
    done(1, '{"message":"expected head sha"}', "gh: expected head sha didn’t match current head ref. (HTTP 422)");
  }
  git(state.server, "fetch", "-q", "origin");
  git(state.server, "checkout", "-q", "-B", state.branch, "origin/" + state.branch);
  git(state.server, "merge", "-q", "--no-edit", "origin/main");
  git(state.server, "push", "-q", "origin", state.branch);
  state.viewErrors = state.viewErrorsAfterUpdate ?? 0;
  done(0, JSON.stringify({ message: "Updating pull request branch.", url: "https://example.invalid" }));
}
if (args[0] === "pr" && args[1] === "merge" && args.includes("--disable-auto")) {
  state.armed = false;
  done(0);
}
done(1, "", "stub gh: unexpected call: " + args.join(" "));
`;

const LINES = ["one", "two", "three", "four", "five", "six", "seven", "eight"];

/** A fresh world: main with `a.txt` and `docs.txt`, the ticket branch changing line 1 of `a.txt`, pushed. */
function world() {
  const dir = mkdtempSync(join(tmpdir(), "aletha-catch-up-"));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const origin = join(dir, "origin.git");
  const seed = join(dir, "seed");
  const init = { cwd: dir, env: process.env, quiet: true, branch: "main" };
  initScratchGit({ ...init, target: origin, bare: true });
  initScratchGit({ ...init, target: seed });
  writeFileSync(join(seed, "a.txt"), `${LINES.join("\n")}\n`);
  writeFileSync(join(seed, "docs.txt"), "docs\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "main");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "-q", "origin", "main");
  function clone(name, ...args) {
    const target = join(dir, name);
    git(dir, "clone", "-q", ...args, origin, target);
    configureScratchGit({ cwd: dir, env: process.env, target });
    return target;
  }
  const local = clone("local");
  git(local, "switch", "-q", "-c", BRANCH);
  writeFileSync(join(local, "a.txt"), `ONE\n${LINES.slice(1).join("\n")}\n`);
  git(local, "commit", "-qam", "branch");
  git(local, "push", "-q", "-u", "origin", BRANCH);
  const server = clone("server");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  stub.bin = bin;
  stub.script = STUB_GH.replace(/^#!.*\n/, "");
  const stateFile = join(bin, "state.json");
  const initial = { origin, server, branch: BRANCH, pr: PR, armed: true, merged: false };
  writeFileSync(stateFile, JSON.stringify({ ...initial, green: [], calls: [], lagViews: 0 }));
  const read = () => JSON.parse(readFileSync(stateFile, "utf8"));
  let moves = 0;
  return {
    local,
    seed,
    clone,
    head: git(local, "rev-parse", "HEAD"),
    git,
    read,
    state(edit) {
      const state = read();
      edit(state);
      writeFileSync(stateFile, JSON.stringify(state));
    },
    updateCalls: () => read().calls.filter((call) => call.includes("/update-branch")),
    /** Commits `content` to `path` on main and pushes it. */
    moveMain(path = `main-${(moves += 1)}.txt`, content = "main\n") {
      git(seed, "pull", "-q", "--ff-only", "origin", "main");
      writeFileSync(join(seed, path), content);
      git(seed, "add", "-A");
      git(seed, "commit", "-qm", `main: ${path}`);
      git(seed, "push", "-q", "origin", "main");
    },
    /** GitHub's squash of the PR on main, which GitHub does not record: the PR still reads behind. */
    squashOnMain() {
      git(seed, "fetch", "-q", "origin");
      git(seed, "pull", "-q", "--ff-only", "origin", "main");
      git(seed, "merge", "-q", "--squash", `origin/${BRANCH}`);
      git(seed, "commit", "-qm", "squash");
      git(seed, "push", "-q", "origin", "main");
    },
    remoteHead: () => git(origin, "rev-parse", `refs/heads/${BRANCH}`),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * The ops of `shipWait` on world `w`, with a fake clock and a record of what ran. `tick`: how far
 * a sleep moves the clock (default: the pause asked for). `recorded`: the keys the ticket's records
 * hold (none by default), as `mergeKeepsKey` reads them.
 */
function opsFor(
  w,
  { onChecks = () => {}, checks = { green: true, failed: [] }, tick, recorded = [] } = {},
) {
  const record = { checks: [], rerun: 0, disarm: 0, said: [], clock: 0 };
  const ops = {
    git: (args) => run("git", args, { cwd: w.local }),
    sleep: (ms) => (record.clock += tick ?? ms),
    now: () => record.clock,
    say: (line) => record.said.push(line),
    branchFiles: () => branchFiles(w.local),
    mergeKeepsKey: () => mergeKeepsKey(w.local, BASE_REF, recorded),
    waitForChecks: (sha) => {
      record.checks.push(sha);
      w.state((state) => state.green.push(sha));
      onChecks(sha);
    },
    staticChecks: () => checks,
    rerunProofs: () => (record.rerun += 1),
    disarm: () => {
      record.disarm += 1;
      disarmAutoMerge({ repo: REPO, pr: PR }, ops);
    },
    mergeNow: () => {
      throw new Error("poll mode merges before the wait; not reached here");
    },
  };
  return { ops, record };
}

function waitOf(w, plan = MERGE_PLAN) {
  const url = `https://example.invalid/pull/${PR}`;
  return { repo: REPO, pr: PR, url, branch: BRANCH, head: w.head, plan, mode: "native" };
}

/** The error `fn` throws (fails the test when it returns). */
function thrown(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal");
}

let w;
beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(GIT|GH|ALETHA)_/.test(key)) vi.stubEnv(key, undefined);
  }
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  for (const role of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${role}_NAME`, "probe");
    vi.stubEnv(`GIT_${role}_EMAIL`, "probe@example.invalid");
  }
  w = world();
});

afterEach(() => {
  stub.bin = null;
  w.cleanup();
  vi.unstubAllEnvs();
});

it("catch-up world disables maintenance locally", () => {
  const { origin, server } = w.read();
  for (const repo of [origin, w.seed, w.local, server]) {
    expect(w.git(repo, "config", "--local", "--get", "gc.auto")).toBe("0");
    expect(w.git(repo, "config", "--local", "--get", "maintenance.auto")).toBe("false");
  }
});

describe("shipWait: catch-up on the auto-merge path", () => {
  it("main moves once: one update on GitHub, the local branch at the new head, merged", () => {
    w.moveMain("docs.txt", "docs changed on main\n");
    const { ops, record } = opsFor(w);
    const result = shipWait(waitOf(w), ops);
    const head = w.remoteHead();
    expect(head).not.toBe(w.head);
    expect(result).toEqual({ path: "merged", head });
    expect(w.git(w.local, "rev-parse", "HEAD")).toBe(head);
    expect(w.git(w.local, "status", "--porcelain")).toBe("");
    expect(w.updateCalls()).toEqual([
      `api repos/${REPO}/pulls/${PR}/update-branch -X PUT -f expected_head_sha=${w.head}`,
    ]);
    expect(record.checks).toEqual([w.head, head]);
    expect(record.said).toContain(
      `ship: main moved; updated PR #${PR} to ${head.slice(0, 7)} (1/3)`,
    );
    expect(w.read().armed).toBe(true);
  });

  it("GitHub lags (BEHIND, but main is already in): waits on the fake clock, no update", () => {
    w.state((state) => (state.lagViews = 1));
    const { ops, record } = opsFor(w);
    expect(shipWait(waitOf(w), ops)).toEqual({ path: "merged", head: w.head });
    expect(w.updateCalls()).toEqual([]);
    expect(record.clock).toBe(10_000);
  });

  it("clean merge in a shared file: main edits a.txt away from the branch's hunk; updated on GitHub with the trial merge's tree, still armed", () => {
    // Review and proofs recorded with the change key of the branch as it waits.
    const reviewed = changeKey(w.local);
    w.moveMain("a.txt", `${LINES.slice(0, -1).join("\n")}\nEIGHT\n`);
    const { ops, record } = opsFor(w, { recorded: [reviewed, reviewed] });
    const result = shipWait(waitOf(w), ops);
    const head = w.remoteHead();
    expect(result).toEqual({ path: "merged", head });
    expect(w.updateCalls()).toHaveLength(1);
    expect(record).toMatchObject({ disarm: 0, rerun: 0 });
    expect(w.read().armed).toBe(true);
    expect(record.said).toContain(
      "ship: main changed a.txt away from this branch's hunks; proofs and review stay current",
    );
    expect(record.said).toContain(
      `ship: main moved; updated PR #${PR} to ${head.slice(0, 7)} (1/3)`,
    );
    // GitHub's merge commit (the stub merges in its own clone) has the tree of the trial merge.
    const trial = w.git(w.local, "merge-tree", "--write-tree", w.head, "refs/remotes/origin/main");
    expect(w.git(w.local, "rev-parse", `${head}^{tree}`)).toBe(trial);
    expect(readFileSync(join(w.local, "a.txt"), "utf8")).toMatch(/^ONE\n[\s\S]*\nEIGHT\n$/);
  });

  it("clean merge in a shared file next to the branch's hunk: no update call, disarmed, merged here, not pushed", () => {
    w.moveMain("a.txt", `${LINES.slice(0, 2).join("\n")}\nTHREE\n${LINES.slice(3).join("\n")}\n`);
    const { ops, record } = opsFor(w, { checks: { green: false, failed: ["review"] } });
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error).toBeInstanceOf(Refusal);
    expect(error).not.toBeInstanceOf(ArmedRefusal);
    expect(error.message).toBe(
      `main changed files this branch changes while PR #${PR} waited (a.txt); merged origin/main here (not pushed) and re-ran the proofs; auto-merge is cancelled`,
    );
    expect(error.next).toContain("the review record is stale: do a re-review round");
    expect(w.updateCalls()).toEqual([]);
    expect(record).toMatchObject({ disarm: 1, rerun: 1 });
    expect(w.read().armed).toBe(false);
    expect(record.said).toContain(
      `ship: main changed a.txt, which this branch changes too, and the merge does not keep its proofs and review current; cancelling auto-merge on PR #${PR} and merging origin/main here`,
    );
    // Merged locally: main's commit is in HEAD; the PR's branch on origin is untouched.
    const main = w.git(w.local, "rev-parse", "refs/remotes/origin/main");
    expect(w.git(w.local, "merge-base", "HEAD", main)).toBe(main);
    expect(readFileSync(join(w.local, "a.txt"), "utf8")).toMatch(/^ONE\ntwo\nTHREE\n/);
    expect(w.remoteHead()).toBe(w.head);
  });

  it("clean merge in a shared file with a record holding another key (the content key of #155): disarmed, merged here", () => {
    const recorded = [changeKey(w.local), "c".repeat(64)];
    w.moveMain("a.txt", `${LINES.slice(0, -1).join("\n")}\nEIGHT\n`);
    const { ops, record } = opsFor(w, { recorded });
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error.message).toMatch(/^main changed files this branch changes while PR #12 waited/);
    expect(w.updateCalls()).toEqual([]);
    expect(record).toMatchObject({ disarm: 1, rerun: 1 });
    expect(w.remoteHead()).toBe(w.head);
  });

  it("clean merge in a shared file, but the trial merge fails: said, disarmed, merged here", () => {
    w.moveMain("a.txt", `${LINES.slice(0, -1).join("\n")}\nEIGHT\n`);
    const { ops, record } = opsFor(w);
    ops.mergeKeepsKey = () => {
      throw new Error("git merge-tree failed (exit 129): usage: git merge-tree");
    };
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error.message).toMatch(/^main changed files this branch changes while PR #12 waited/);
    expect(record.said).toContain(
      "ship: the trial merge of origin/main failed (git merge-tree failed (exit 129): usage: git merge-tree); treating the merge as one that changes this branch's hunks",
    );
    expect(w.updateCalls()).toEqual([]);
    expect(record).toMatchObject({ disarm: 1, rerun: 1 });
  });

  it("clean merge in a shared file, but the bundle has a stray: the stray and its rm are said", () => {
    w.moveMain("a.txt", `${LINES.slice(0, -1).join("\n")}\nEIGHT\n`);
    const { ops, record } = opsFor(w);
    const strays = mkdtempSync(join(tmpdir(), "aletha-catch-up-stray-"));
    try {
      mkdirSync(join(strays, ".aletha/evidence"), { recursive: true });
      writeFileSync(join(strays, ".aletha/evidence/.DS_Store"), "");
      ops.mergeKeepsKey = () => recordedKeys(strays, 12);
      thrown(() => shipWait(waitOf(w), ops));
    } finally {
      rmSync(strays, { recursive: true, force: true });
    }
    expect(record.said).toContain(
      "ship: the trial merge of origin/main failed (the evidence bundle of #12 is invalid: .aletha/evidence/.DS_Store: unexpected file; .aletha/evidence/ holds only the ticket folders <N>/, each a directory. Fix: remove it: rm .aletha/evidence/.DS_Store); treating the merge as one that changes this branch's hunks",
    );
    expect(record).toMatchObject({ disarm: 1, rerun: 1 });
  });

  it("not a clean merge in a shared file (a conflict): the local merge is aborted and named", () => {
    w.moveMain("a.txt", `uno\n${LINES.slice(1).join("\n")}\n`);
    const { ops, record } = opsFor(w);
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error.message).toMatch(
      new RegExp(`^merging origin/main failed \\(auto-merge on PR #${PR} is cancelled\\):`),
    );
    expect(error.next).toContain("resolve the conflicts");
    expect(record).toMatchObject({ disarm: 1, rerun: 0 });
    expect(w.git(w.local, "rev-parse", "HEAD")).toBe(w.head);
    expect(w.git(w.local, "status", "--porcelain")).toBe("");
    expect(w.updateCalls()).toEqual([]);
  });

  it("the catch-up limit: three updates, then a refusal that keeps auto-merge armed", () => {
    // main moves again whenever the checks of a head went green
    const { ops, record } = opsFor(w, { onChecks: () => w.moveMain() });
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error).toBeInstanceOf(ArmedRefusal);
    expect(error.message).toBe(`PR #${PR} fell behind main again after 3 updates by this ship`);
    expect(error.next).toContain("auto-merge stays armed and the ticket In review");
    expect(w.updateCalls()).toHaveLength(3);
    expect(record.checks).toHaveLength(4);
    expect(record.said.filter((line) => line.startsWith("ship: main moved;"))).toHaveLength(3);
    expect(record.said.at(-1)).toMatch(/\(3\/3\)$/);
    expect(w.read().armed).toBe(true);
    expect(w.git(w.local, "rev-parse", "HEAD")).toBe(w.remoteHead());
  });

  it("the update made evidence or review red: refused (disarmed by ship), after the fast-forward", () => {
    w.moveMain();
    const red = { green: false, failed: ["evidence"] };
    const { ops, record } = opsFor(w, { checks: red });
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error).not.toBeInstanceOf(ArmedRefusal);
    const head = w.remoteHead();
    expect(error.message).toBe(
      `the merge of main that GitHub made on PR #${PR} at ${head.slice(0, 7)} left evidence red; auto-merge is cancelled`,
    );
    expect(w.git(w.local, "rev-parse", "HEAD")).toBe(head);
    expect(record.checks).toEqual([w.head]);
  });

  it("the update call refused with 422 (the head moved): refused, local branch unchanged", () => {
    w.moveMain();
    // someone else pushes to the PR's branch after ship watched its checks
    const other = w.clone("other", "-b", BRANCH);
    writeFileSync(join(other, "other.txt"), "other\n");
    w.git(other, "add", "-A");
    w.git(other, "commit", "-qm", "other");
    w.git(other, "push", "-q", "origin", BRANCH);
    const pushed = w.remoteHead();
    const { ops } = opsFor(w);
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error.message).toBe(
      `GitHub refused to update PR #${PR}: its head is no longer ${w.head.slice(0, 7)} (gh: expected head sha didn’t match current head ref. (HTTP 422))`,
    );
    expect(error.next).toContain("someone pushed to the branch");
    expect(w.git(w.local, "rev-parse", "HEAD")).toBe(w.head);
    expect(w.remoteHead()).toBe(pushed);
  });

  it("the update call refused with 403: refused, local and remote branch unchanged", () => {
    // The one test of this file with `gh` as a process on PATH: a refusal's exit code and stderr.
    ghAsProcess();
    w.moveMain();
    w.state(
      (state) => (state.updateError = "gh: Resource not accessible by integration (HTTP 403)"),
    );
    const { ops } = opsFor(w);
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error.message).toBe(
      `GitHub refused to update PR #${PR} (gh: Resource not accessible by integration (HTTP 403))`,
    );
    expect(error.next).toContain("an App needs Pull requests and Contents: Read and write");
    expect(w.updateCalls()).toHaveLength(1);
    expect(w.git(w.local, "rev-parse", "HEAD")).toBe(w.head);
    expect(w.remoteHead()).toBe(w.head);
    // Under the App, gh's 403 is refused before this message, naming the permissions.
    const args = ["api", `repos/${REPO}/pulls/${PR}/update-branch`, "-X", "PUT"];
    expect(ghPermission(args)).toMatch(/^Pull requests: Read and write, Contents: Read and write/);
  });

  it("the human path returns after the checks: no gh call at all, even when main moved", () => {
    w.moveMain();
    const { ops, record } = opsFor(w);
    const human = { path: "human", arm: false, wait: "required" };
    expect(shipWait(waitOf(w, human), ops)).toEqual({ path: "human" });
    expect(w.read().calls).toEqual([]);
    expect(record.checks).toEqual([w.head]);
    expect(record.said).toEqual([
      `ship: waiting for checks on https://example.invalid/pull/${PR} (required checks only)`,
    ]);
  });
});

describe("shipWait: identical squash tree on main, unrecorded by GitHub (#1119)", () => {
  const WAITS = () =>
    `ship: main already holds the exact tree of ${w.head.slice(0, 7)}; waiting for GitHub to show PR #${PR} as merged`;
  /** The PR, its branch and the checkout are as before the wait. */
  function expectUntouched(record) {
    expect(w.updateCalls()).toEqual([]);
    expect(record).toMatchObject({ disarm: 0, rerun: 0, checks: [w.head] });
    expect(w.read().armed).toBe(true);
    expect(w.remoteHead()).toBe(w.head);
    expect(w.git(w.local, "rev-parse", "HEAD")).toBe(w.head);
    expect(w.git(w.local, "status", "--porcelain")).toBe("");
  }

  it("waits until GitHub shows MERGED, also when main moved on after the squash", () => {
    w.squashOnMain();
    w.moveMain("a.txt", "rewritten on main after the squash\n");
    const { ops, record } = opsFor(w);
    const sleep = ops.sleep;
    ops.sleep = (ms) => {
      sleep(ms);
      if (record.clock >= 60_000) w.state((state) => (state.merged = true));
    };
    expect(shipWait(waitOf(w), ops)).toEqual({ path: "merged", head: w.head });
    expect(record.clock).toBe(60_000);
    expect(record.said.filter((line) => line === WAITS())).toHaveLength(1);
    expectUntouched(record);
  });

  it.each(["BEHIND", "DIRTY"])(
    "a PR that stays open and %s ends at the deadline: no success, sent to GitHub, still armed",
    (status) => {
      w.squashOnMain();
      w.state((state) => (state.staleStatus = status));
      const { ops, record } = opsFor(w);
      const error = thrown(() => shipWait(waitOf(w), ops));
      expect(error).toBeInstanceOf(ArmedRefusal);
      expect(error.message).toBe(
        `main already holds the exact tree of PR #${PR}, but GitHub still shows it open after 15 min`,
      );
      expect(error.next).toContain(`do not ship again yet: check PR #${PR}`);
      expect(record.clock).toBe(15 * 60_000 + 10_000);
      expectUntouched(record);
    },
  );

  it("after the last update a ship may make, too", () => {
    let heads = 0;
    const onChecks = () => {
      heads += 1;
      if (heads <= 3) w.moveMain();
      else w.squashOnMain();
    };
    const { ops, record } = opsFor(w, { onChecks });
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error.message).toContain("main already holds the exact tree");
    expect(w.updateCalls()).toHaveLength(3);
    expect(record.disarm).toBe(0);
  });

  it("a local HEAD other than the watched head is refused as before, whatever main holds", () => {
    w.squashOnMain();
    w.git(w.local, "commit", "-q", "--allow-empty", "-m", "local only");
    const { ops, record } = opsFor(w);
    const moved = thrown(() => shipWait(waitOf(w), ops));
    expect(moved.message).toContain(`the head of PR #${PR} that ship watched`);
    expect(record.said).not.toContain(WAITS());
  });
});

describe("shipWait: read failure in the merge wait (#190)", () => {
  const BAD_GATEWAY = "gh: Bad Gateway (HTTP 502)";
  const retryLine = `ship: gh pr view failed (${BAD_GATEWAY}); reading PR #${PR} again`;

  it("one failed gh pr view in the merge wait is read again: merged, never disarmed", () => {
    w.state((state) => Object.assign(state, { viewErrors: 1, viewError: BAD_GATEWAY }));
    const { ops, record } = opsFor(w);
    expect(shipWait(waitOf(w), ops)).toEqual({ path: "merged", head: w.head });
    expect(record.said).toContain(retryLine);
    expect(record).toMatchObject({ disarm: 0, clock: 15_000 });
    expect(w.read().armed).toBe(true);
  });

  it("one failed gh pr view in the new-head wait after an update is read again: merged", () => {
    w.moveMain();
    w.state((state) => Object.assign(state, { viewErrorsAfterUpdate: 1, viewError: BAD_GATEWAY }));
    const { ops, record } = opsFor(w);
    const head = () => w.remoteHead();
    expect(shipWait(waitOf(w), ops)).toEqual({ path: "merged", head: head() });
    const updated = record.said.indexOf(
      `ship: main moved; updated PR #${PR} to ${head().slice(0, 7)} (1/3)`,
    );
    expect(record.said.indexOf(retryLine)).toBeGreaterThan(-1);
    expect(record.said.indexOf(retryLine)).toBeLessThan(updated);
    expect(record.disarm).toBe(0);
    expect(w.read().armed).toBe(true);
  });

  it("a gh pr view that keeps failing ends at the merge deadline; auto-merge stays armed", () => {
    w.state((state) => Object.assign(state, { viewErrors: 1000, viewError: BAD_GATEWAY }));
    // every pause takes 5 min on the fake clock
    const { ops, record } = opsFor(w, { tick: 5 * 60_000 });
    const error = thrown(() => shipWait(waitOf(w), ops));
    expect(error).toBeInstanceOf(ArmedRefusal);
    expect(error.message).toBe(
      `could not read PR #${PR} within 15 min: gh pr view failed (${BAD_GATEWAY})`,
    );
    expect(error.next).toBe(
      `auto-merge on PR #${PR} stays armed and the ticket In review; once GitHub answers again: node tools/ticket.mjs ship`,
    );
    expect(record.said.filter((line) => line === retryLine)).toHaveLength(3);
    expect(record.disarm).toBe(0);
    expect(w.read().armed).toBe(true);
    expect(w.read().calls.some((call) => call.includes("--disable-auto"))).toBe(false);
  });
});

describe("syncBranch: a second ship on a branch GitHub updated", () => {
  const gitIn = () => (args) => run("git", args, { cwd: w.local });
  const updateOnGitHub = () => {
    const call = gh([
      "api",
      `repos/${REPO}/pulls/${PR}/update-branch`,
      "-X",
      "PUT",
      "-f",
      `expected_head_sha=${w.head}`,
    ]);
    expect(call.code).toBe(0);
    return w.remoteHead();
  };

  it("fast-forwards to origin/<branch> and leaves nothing of main to merge", () => {
    w.moveMain();
    const updated = updateOnGitHub();
    w.git(w.local, "fetch", "-q", "origin");
    const git = gitIn();
    expect(syncBranch(git, BRANCH)).toBe(
      `ship: fast-forwarded ${BRANCH} to origin/${BRANCH} (${updated.slice(0, 7)}), which GitHub updated`,
    );
    expect(w.git(w.local, "rev-parse", "HEAD")).toBe(updated);
    expect(git(["merge-base", "--is-ancestor", "origin/main", "HEAD"]).code).toBe(0);
    expect(syncBranch(git, BRANCH)).toBeNull();
    // the push ship makes next offers nothing new
    expect(w.git(w.local, "rev-list", "--count", `origin/${BRANCH}..HEAD`)).toBe("0");
  });

  it("merges origin/<branch> when the local branch has new commits too", () => {
    w.moveMain();
    const updated = updateOnGitHub();
    writeFileSync(join(w.local, "fix.txt"), "fix\n");
    w.git(w.local, "add", "-A");
    w.git(w.local, "commit", "-qm", "fix");
    w.git(w.local, "fetch", "-q", "origin");
    const git = gitIn();
    expect(syncBranch(git, BRANCH)).toBe(
      `ship: merged origin/${BRANCH} (${updated.slice(0, 7)}) into ${BRANCH}: GitHub changed it since the last push`,
    );
    expect(git(["merge-base", "--is-ancestor", updated, "HEAD"]).code).toBe(0);
    expect(git(["merge-base", "--is-ancestor", "origin/main", "HEAD"]).code).toBe(0);
    expect(syncBranch(git, BRANCH)).toBeNull();
  });
});
