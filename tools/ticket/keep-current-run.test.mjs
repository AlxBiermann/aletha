// `keep-current` without `--dry-run` (#326): the update loop against a stub `gh` that plays GitHub
// (the pattern of `tools/ticket/catch-up.test.mjs`), real git in temp repos and a fake clock. The
// stub answers from `state.json` and makes the update itself as a real merge of origin/main into
// the PR head; between two polls the test's `sleep` advances the clock and GitHub (`tick`): the
// checks of an updated head go through their frames, a green, approved, armed PR that is up to
// date merges, and every other open PR reads `UNKNOWN` twice after a merge, as measured on
// 2026-11-23.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileFunction } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../lib/sh.mjs";
import {
  CHECKS_LIMIT_MS,
  PR_LIMIT_MS,
  RUN_LIMIT_MS,
  exitCode,
  keepCurrentRun,
  liveRunOps,
  checksVerdict,
  summaryLines,
  updateVerdict,
  viewVerdict,
} from "./keep-current-run.mjs";

// The stub `gh` of a test's world, answered in this process: `run("gh", …)` of tools/lib/sh.mjs
// (the one way the ticket tools start `gh`) runs the stub's script here instead of as a Node
// process per call, 790 of them in this file. `gh` as a process on PATH stays covered by
// catch-up.test.mjs and keep-current.test.mjs.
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

const OWNER = "AlxBiermann";
const REPO = "o/r";
const POLICY = { board: { repo: REPO }, branchPrefix: "agent/", codeOwner: OWNER };
const IDENTITY = { kind: "shared", reason: "a test", tracker: "github-labels" };
const GREEN = [
  { name: "gate", bucket: "pass" },
  { name: "gate-exec", bucket: "pass" },
  { name: "workflow-lint", bucket: "pass" },
];
const PENDING = [
  { name: "gate", bucket: "pending" },
  { name: "gate-exec", bucket: "pending" },
  { name: "workflow-lint", bucket: "pass" },
];
const CANCELLED = [
  { name: "gate", bucket: "cancel" },
  { name: "gate-exec", bucket: "cancel" },
  { name: "workflow-lint", bucket: "pending" },
];
/**
 * The checks of an updated head, one frame per poll (10 s): the old runs cancelled, then a CI
 * round that turns green 130 s after the update.
 */
const CI_ROUND = [CANCELLED, CANCELLED, ...Array(10).fill(PENDING), GREEN];
const LINES = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const HEADER = "keep-current: acting as the shared login (a test)";
/** Every `gh` call that writes, or names a write. */
const WRITES =
  /\bPUT\b|\bPOST\b|\bPATCH\b|\bDELETE\b|mutation|pr merge|pr review|pr edit|pr comment|pr ready|pr close|issue (edit|comment|close)|--add-label|--remove-label|label (create|edit|delete)|--disable-auto|--auto\b/;

const short = (sha) => sha.slice(0, 7);
const lineAt = (i, value) => `${LINES.map((line, at) => (at === i ? value : line)).join("\n")}\n`;

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

const temps = [];
beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(GIT|GH|ALETHA)_/.test(key)) vi.stubEnv(key, undefined);
  }
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  // git starts `git maintenance run --auto --detach` after a commit, fetch or merge: a process
  // that may still write into a world `afterEach` is removing (ENOTEMPTY, seen once for #670).
  vi.stubEnv("GIT_CONFIG_COUNT", "1");
  vi.stubEnv("GIT_CONFIG_KEY_0", "maintenance.auto");
  vi.stubEnv("GIT_CONFIG_VALUE_0", "false");
  for (const role of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${role}_NAME`, "probe");
    vi.stubEnv(`GIT_${role}_EMAIL`, "probe@example.invalid");
  }
});

afterEach(() => {
  stub.bin = null;
  vi.unstubAllEnvs();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// GitHub as the command sees it, from `state.json` next to the script. Every call is logged; an
// unknown one fails. `PUT …/update-branch` merges origin/main into the head in the `github`
// clone and pushes the branch, as GitHub's update does, unless `refuse` names an answer.
const STUB_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const file = path.join(__dirname, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
state.calls.push(args.join(" "));
const flag = (name) => args[args.indexOf(name) + 1];
const done = (code, out, err) => {
  fs.writeFileSync(file, JSON.stringify(state));
  if (out !== undefined) process.stdout.write(out + "\\n");
  if (err) process.stderr.write(err + "\\n");
  process.exit(code);
};
const pick = (object, fields) => Object.fromEntries(fields.split(",").map((k) => [k, object[k]]));
const git = (...a) => execFileSync("git", a, { cwd: state.github, encoding: "utf8" }).trim();
if (args[0] === "issue" && args[1] === "list" && flag("--label") === "main-red") {
  done(0, JSON.stringify(state.redIssues));
}
if (args[0] === "pr" && args[1] === "list") {
  done(0, JSON.stringify(Object.keys(state.views).map((n) => ({ number: Number(n) }))));
}
if (args[0] === "pr" && args[1] === "view") {
  const view = state.views[args[2]];
  if (!view) done(1, "", "GraphQL: Could not resolve to a PullRequest");
  if (state.failReads[args[2]] > 0) {
    state.failReads[args[2]] -= 1;
    done(1, "", "error connecting to api.github.com");
  }
  const shown = { ...view };
  if (view.state === "OPEN" && state.unknownReads[args[2]] > 0) {
    state.unknownReads[args[2]] -= 1;
    shown.mergeStateStatus = "UNKNOWN";
  }
  done(0, JSON.stringify(pick(shown, flag("--json"))));
}
if (args[0] === "pr" && args[1] === "checks" && args.includes("--required")) {
  const checks = state.checks[args[2]] ?? [];
  state.checkReads.push(args[2] + ":" + checks.map((c) => c.bucket).join(","));
  if (checks.length === 0) done(1, "", "no required checks reported on the 'x' branch");
  done(0, JSON.stringify(checks));
}
const reviews = /^repos\\/o\\/r\\/pulls\\/(\\d+)\\/reviews\\?per_page=100$/.exec(args[2] ?? "");
if (args[0] === "api" && args[1] === "--paginate" && reviews) {
  if (state.failReviews[reviews[1]] > 0) {
    state.failReviews[reviews[1]] -= 1;
    done(1, "", "error connecting to api.github.com");
  }
  done(0, (state.reviews[reviews[1]] ?? []).map((r) => JSON.stringify(r)).join("\\n"));
}
if (args[0] === "api" && args[1] === "repos/o/r/rules/branches/main?per_page=100") {
  done(0, JSON.stringify(state.rules));
}
if (args[0] === "api" && args[1] === "graphql") {
  done(0, "");
}
const update = /^repos\\/o\\/r\\/pulls\\/(\\d+)\\/update-branch$/.exec(args[1] ?? "");
if (args[0] === "api" && update && flag("-X") === "PUT") {
  const n = update[1];
  const view = state.views[n];
  const refusal = state.refuse[n];
  if (refusal) done(1, "", refusal);
  if (flag("-f") !== "expected_head_sha=" + view.headRefOid) done(1, "", "gh: wrong sha (HTTP 422)");
  git("fetch", "-q", "origin");
  git("checkout", "-q", "--detach", view.headRefOid);
  git("merge", "-q", "--no-edit", "origin/main");
  git("push", "-q", "origin", "HEAD:refs/heads/" + view.headRefName);
  const head = git("rev-parse", "HEAD");
  const sim = state.sim[n] ?? {};
  for (const review of state.reviews[n] ?? []) {
    if (review.state === "APPROVED" && !sim.lateMove) review.commit_id = head;
    if (sim.dismiss) review.state = "DISMISSED";
  }
  if (sim.dismiss) view.reviewDecision = "REVIEW_REQUIRED";
  if (sim.disarm) view.autoMergeRequest = null;
  view.headRefOid = head;
  view.mergeStateStatus = "BLOCKED";
  state.checks[n] = [];
  state.frames[n] = [...(sim.round ?? CI_ROUND)];
  done(0, JSON.stringify({ message: "Updating pull request branch." }));
}
done(1, "", "stub gh: unexpected call: " + args.join(" "));
`;

/**
 * A bare `origin` with `main`, the checkout the command runs in (`local`), a clone that pushes PR
 * branches (`author`), one that moves main (`seed`) and one the stub updates PRs in (`github`).
 */
function world() {
  const dir = mkdtempSync(join(tmpdir(), "aletha-keep-current-run-"));
  temps.push(dir);
  const origin = join(dir, "origin.git");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  const seed = join(dir, "seed");
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "a.txt"), `${LINES.join("\n")}\n`);
  writeFileSync(join(seed, "docs.txt"), "docs\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "main");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "-q", "origin", "main");
  for (const clone of ["local", "author", "github"]) git(dir, "clone", "-q", origin, clone);
  const local = join(dir, "local");
  const author = join(dir, "author");
  const calls = [];
  return {
    dir,
    origin,
    local,
    github: join(dir, "github"),
    calls,
    git: (args) => {
      calls.push(args.join(" "));
      return run("git", args, { cwd: local });
    },
    /** Pushes branch `name` from main with `files` written; returns its head. */
    branch(name, files) {
      git(author, "fetch", "-q", "origin");
      git(author, "checkout", "-q", "-B", name, "origin/main");
      for (const [path, content] of Object.entries(files))
        writeFileSync(join(author, path), content);
      git(author, "add", "-A");
      git(author, "commit", "-qm", name);
      git(author, "push", "-q", "-f", "origin", name);
      return git(author, "rev-parse", "HEAD");
    },
    moveMain(path, content) {
      git(seed, "pull", "-q", "--ff-only", "origin", "main");
      writeFileSync(join(seed, path), content);
      git(seed, "commit", "-qam", `main: ${path}`);
      git(seed, "push", "-q", "origin", "main");
    },
    refs: () => git(origin, "for-each-ref", "--format=%(refname) %(objectname)"),
  };
}

const armedBy = (login) => ({ enabledAt: "now", enabledBy: { login } });
const approved = (head) => [{ user: { login: OWNER }, state: "APPROVED", commit_id: head }];

/** The view of PR `n` from branch `name` at `head`: approved and armed by the owner, behind. */
function viewOf(n, name, head, edit = {}) {
  return {
    number: n,
    state: "OPEN",
    isDraft: false,
    baseRefName: "main",
    headRefName: name,
    headRefOid: head,
    isCrossRepository: false,
    reviewDecision: "APPROVED",
    autoMergeRequest: armedBy(OWNER),
    mergeStateStatus: "BEHIND",
    ...edit,
  };
}

/**
 * Installs the stub in world `w`. `prs` maps a number to `{ name, files, view?, sim? }`: a branch
 * pushed from main, approved and armed by the owner, its old head's checks green. Then main moves
 * (`docs.txt`, unless `move` is false), so every PR is behind.
 */
function github(w, prs, { move = true, ...state } = {}) {
  const views = {};
  const reviews = {};
  const checks = {};
  const sim = {};
  for (const [n, pr] of Object.entries(prs)) {
    const head = w.branch(pr.name, pr.files);
    views[n] = viewOf(Number(n), pr.name, head, pr.view);
    reviews[n] = approved(head);
    checks[n] = GREEN;
    sim[n] = pr.sim ?? {};
  }
  if (move) w.moveMain("docs.txt", "docs changed on main\n");
  const bin = join(w.dir, "bin");
  mkdirSync(bin);
  const script = STUB_GH.replace(
    "const file =",
    `const CI_ROUND = ${JSON.stringify(CI_ROUND)};\nconst file =`,
  );
  stub.bin = bin;
  stub.script = script.replace(/^#!.*\n/, "");
  const file = join(bin, "state.json");
  const rules = [{ type: "pull_request", parameters: { required_review_thread_resolution: true } }];
  const initial = {
    github: w.github,
    redIssues: [],
    unknownReads: {},
    failReads: {},
    failReviews: {},
    refuse: {},
    frames: {},
    checkReads: [],
    calls: [],
    rules,
    views,
    reviews,
    checks,
    sim,
  };
  writeFileSync(file, JSON.stringify({ ...initial, ...state }));
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  const write = (next) => writeFileSync(file, JSON.stringify(next));
  return { read, write };
}

const BLOCKS_MERGE = ["BEHIND", "DIRTY"];

/**
 * GitHub between two polls: an updated head's checks take their next frame; a PR whose checks
 * were green before this tick and that is approved, armed and up to date merges, after which
 * every other open PR reads `UNKNOWN` twice. Pure over `state`.
 */
function tick(state) {
  for (const [n, view] of Object.entries(state.views)) {
    if (view.state !== "OPEN") continue;
    const frames = state.frames[n] ?? [];
    if (frames.length > 0) {
      state.checks[n] = frames.shift();
      continue;
    }
    const green = state.checks[n].length > 0 && state.checks[n].every((c) => c.bucket === "pass");
    const ready = view.reviewDecision === "APPROVED" && view.autoMergeRequest !== null;
    const mergeable = !BLOCKS_MERGE.includes(view.mergeStateStatus) && !state.sim[n]?.noMerge;
    if (!green || !ready || !mergeable) continue;
    view.state = "MERGED";
    for (const other of Object.keys(state.views)) {
      if (other !== n && state.views[other].state === "OPEN") state.unknownReads[other] = 2;
    }
  }
}

/**
 * Runs the update loop over `numbers` in world `w` with GitHub `gh`; every `sleep` advances the
 * fake clock by its time times `warp`, lets GitHub `tick`, then calls `hook(state, ticks, clock)`
 * (it may change the state, move main, or return a number of ms to add to the clock). A SIGTERM
 * is requested from tick `stopAt` on, or once `stop(said)` says so.
 */
async function runLoop(w, gh, numbers, options = {}) {
  const { hook = () => {}, warp = 1, stopAt = Infinity, stop = () => false } = options;
  const said = [];
  let clock = 0;
  let ticks = 0;
  const ops = {
    root: w.local,
    git: w.git,
    say: (line) => said.push(line),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms * warp;
      ticks += 1;
      const state = gh.read();
      tick(state);
      clock += hook(state, ticks, clock) ?? 0;
      gh.write(state);
    },
    stopRequested: () => (ticks >= stopAt || stop(said) ? "SIGTERM" : null),
  };
  const code = await keepCurrentRun(numbers, { policy: POLICY, identity: IDENTITY }, ops);
  return { said, code, ticks, clock, state: gh.read() };
}

const updates = (state) => state.calls.filter((call) => call.includes("/update-branch"));
const reads = (state, n) => state.calls.filter((call) => call.startsWith(`pr view ${n} `));
const lastLines = (said, count) => said.slice(-count);

describe("updates and merges", () => {
  it("two behind PRs, one at a time: one update each, cancelled checks and UNKNOWN waited out, exit 0", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    const before = gh.read();
    const { said, code, state } = await runLoop(w, gh, [5, 6]);
    const head5 = state.views[5].headRefOid;
    const head6 = state.views[6].headRefOid;
    expect(said).toEqual([
      HEADER,
      "keep-current: 2 PRs, one at a time: #5, #6",
      `keep-current: PR #5: main moved; updated to ${short(head5)} (1/3)`,
      `keep-current: PR #5: required checks green on ${short(head5)}; waiting for its merge`,
      "keep-current: PR #5: merged",
      `keep-current: PR #6: main moved; updated to ${short(head6)} (1/3)`,
      `keep-current: PR #6: required checks green on ${short(head6)}; waiting for its merge`,
      "keep-current: PR #6: merged",
      "keep-current: 2 merged, 0 skipped, 0 still waiting, 0 left alone",
      "  PR #5: merged",
      "  PR #6: merged",
    ]);
    expect(code).toBe(0);
    expect(updates(state)).toEqual([
      `api repos/o/r/pulls/5/update-branch -X PUT -f expected_head_sha=${before.views[5].headRefOid}`,
      `api repos/o/r/pulls/6/update-branch -X PUT -f expected_head_sha=${before.views[6].headRefOid}`,
    ]);
    // One at a time: PR #6 is read only after PR #5 read MERGED, and read UNKNOWN twice first.
    const firstRead6 = state.calls.findIndex((call) => call.startsWith("pr view 6 "));
    const lastRead5 = state.calls.findLastIndex((call) => call.startsWith("pr view 5 "));
    expect(firstRead6).toBeGreaterThan(lastRead5);
    expect(state.unknownReads[6]).toBe(0);
    expect(state.checkReads).toContain("5:cancel,cancel,pending");
    expect(git(w.local, "worktree", "list").split("\n")).toHaveLength(1);
  });
});

describe("falls behind again", () => {
  it("main moves 20 s after the first update, before GitHub moved the approval: no stop, a second update (2/3) once 2 min passed, then it merges", async () => {
    const w = world();
    const sim = { lateMove: true };
    const gh = github(w, { 5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim } });
    let secondAt;
    const hook = (state, ticks, clock) => {
      if (ticks === 2) {
        w.moveMain("docs.txt", "docs changed again\n");
        state.views[5].mergeStateStatus = "BEHIND";
      }
      // GitHub moves the owner's approval to the new head on its own time: here up to 50 s later.
      if (ticks % 5 === 0) state.reviews[5][0].commit_id = state.views[5].headRefOid;
      if (secondAt === undefined && updates(state).length === 2) secondAt = clock;
    };
    const { said, code, state } = await runLoop(w, gh, [5], { hook });
    expect(secondAt).toBeGreaterThan(120_000);
    expect(updates(state)).toHaveLength(2);
    expect(said.filter((line) => line.includes("main moved"))).toEqual([
      expect.stringMatching(/^keep-current: PR #5: main moved; updated to [0-9a-f]{7} \(1\/3\)$/),
      `keep-current: PR #5: main moved; updated to ${short(state.views[5].headRefOid)} (2/3)`,
    ]);
    expect(lastLines(said, 2)).toEqual([
      "keep-current: 1 merged, 0 skipped, 0 still waiting, 0 left alone",
      "  PR #5: merged",
    ]);
    expect(code).toBe(0);
  });

  it("behind a fourth time: no fourth update, still waiting, exit 1", async () => {
    const w = world();
    const gh = github(w, { 5: { name: "agent/5-five", files: { "five.txt": "5\n" } } });
    let moves = 0;
    const behindAfterGreen = (state) => {
      const view = state.views[5];
      const green =
        state.frames[5]?.length === 0 && state.checks[5].every((c) => c.bucket === "pass");
      if (moves >= 4 || view.mergeStateStatus !== "BLOCKED" || !green) return;
      moves += 1;
      w.moveMain("docs.txt", `docs move ${moves}\n`);
      view.mergeStateStatus = "BEHIND";
    };
    const { said, code, state } = await runLoop(w, gh, [5], { hook: behindAfterGreen });
    expect(updates(state)).toHaveLength(3);
    expect(lastLines(said, 2)).toEqual([
      "keep-current: 0 merged, 0 skipped, 1 still waiting, 0 left alone",
      "  PR #5: still waiting: fell behind main again after 3 updates",
    ]);
    expect(code).toBe(1);
  });
});

describe("re-ship", () => {
  it("main changed a line next to its change, and a DIRTY PR: never updated, the next PR still is, exit 1", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "a.txt": lineAt(0, "ONE") } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" }, view: { mergeStateStatus: "DIRTY" } },
      7: { name: "agent/7-seven", files: { "seven.txt": "7\n" } },
    });
    w.moveMain("a.txt", lineAt(1, "TWO"));
    const { said, code, state } = await runLoop(w, gh, [5, 6, 7]);
    expect(updates(state).map((call) => call.split(" ")[1])).toEqual([
      "repos/o/r/pulls/7/update-branch",
    ]);
    expect(lastLines(said, 4)).toEqual([
      "keep-current: 1 merged, 2 skipped, 0 still waiting, 0 left alone",
      "  PR #5: skipped: behind main, and main changed a.txt next to its change: its agent re-ships",
      "  PR #6: skipped: conflicts with main: its agent re-ships",
      "  PR #7: merged",
    ]);
    expect(code).toBe(1);
  });
});

describe("approval dismissed, never left unchecked", () => {
  it("a failed reviews read at the check after the update is read again; the lost auto-merge still stops the run", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim: { disarm: true } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    const hook = (state, ticks) => {
      if (ticks === 12) state.failReviews[5] = 1;
    };
    const { said, code, state } = await runLoop(w, gh, [5, 6], { hook });
    expect(said).toContainEqual(
      expect.stringMatching(/^keep-current: PR #5: gh api --paginate .* failed: error connecting/),
    );
    expect(said).toContainEqual(
      expect.stringMatching(/^keep-current: stopped: GitHub cancelled the auto-merge/),
    );
    expect(updates(state)).toHaveLength(1);
    expect(reads(state, 6)).toEqual([]);
    expect(code).toBe(1);
  });

  it("checks that never turn green after the update: the PR ends still waiting, but the lost auto-merge stops the run first", async () => {
    const w = world();
    const sim = { disarm: true, round: [PENDING] };
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    const { said, code, state } = await runLoop(w, gh, [5, 6], { warp: 30 });
    expect(said).toContainEqual(
      expect.stringMatching(/^keep-current: stopped: GitHub cancelled the auto-merge/),
    );
    expect(updates(state)).toHaveLength(1);
    expect(reads(state, 6)).toEqual([]);
    expect(code).toBe(1);
  });

  it("the check at the end of a PR cannot read the reviews: the run stops rather than update the next PR unchecked", async () => {
    const w = world();
    const sim = { round: [PENDING] };
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    const hook = (state, ticks) => {
      if (ticks === 2) state.failReviews[5] = 1;
    };
    const { said, code, state } = await runLoop(w, gh, [5, 6], { hook, warp: 30 });
    expect(said).toContainEqual(
      expect.stringMatching(
        /^keep-current: stopped: could not read PR #5 to confirm that GitHub kept @AlxBiermann's approval and auto-merge after the update by the shared login \(gh api --paginate .*\); keep-current stops so no other PR is updated unchecked$/,
      ),
    );
    expect(lastLines(said, 2)).toEqual([
      "  PR #5: still waiting: update not confirmed: check PR #5's approval and auto-merge",
      "  PR #6: still waiting: not reached",
    ]);
    expect(updates(state)).toHaveLength(1);
    expect(reads(state, 6)).toEqual([]);
    expect(code).toBe(1);
  });
});

describe("approval dismissed", () => {
  for (const [lost, sim, line, left] of [
    [
      "approval",
      { dismiss: true },
      `keep-current: stopped: GitHub dismissed @${OWNER}'s approval on PR #5 after an update by the shared login; keep-current stops so no other PR loses its approval: approve PR #5 again`,
      /^ {2}PR #5: still waiting: no approval by @AlxBiermann at its head [0-9a-f]{7}: approve PR #5 again$/,
    ],
    [
      "auto-merge",
      { disarm: true },
      `keep-current: stopped: GitHub cancelled the auto-merge @${OWNER} enabled on PR #5 after an update by the shared login; keep-current stops so no other PR loses it: enable auto-merge on PR #5 again`,
      /^ {2}PR #5: still waiting: auto-merge not enabled: enable auto-merge on PR #5 again$/,
    ],
  ]) {
    it(`the ${lost} lost after the first PR's update stops the run: the second is neither read nor updated`, async () => {
      const w = world();
      const gh = github(w, {
        5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim },
        6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
      });
      const { said, code, state } = await runLoop(w, gh, [5, 6]);
      expect(updates(state)).toHaveLength(1);
      expect(reads(state, 6)).toEqual([]);
      expect(said).toContain(line);
      const tail = lastLines(said, 3);
      expect(tail[0]).toBe("keep-current: 0 merged, 0 skipped, 2 still waiting, 0 left alone");
      expect(tail[1]).toMatch(left);
      expect(tail[2]).toBe("  PR #6: still waiting: not reached");
      expect(code).toBe(1);
    });
  }
});

describe("re-qualifies", () => {
  it("the owner cancels his auto-merge after a kept update, then it falls behind: no second update, the next PR goes on", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim: { noMerge: true } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    // Once the command saw the update's checks green (the tick after they turned), the owner
    // cancels auto-merge and another merge leaves the PR behind.
    let greenTicks = 0;
    const hook = (state) => {
      const view = state.views[5];
      if (state.frames[5]?.length === 0) greenTicks += 1;
      if (greenTicks !== 2) return;
      view.autoMergeRequest = null;
      view.mergeStateStatus = "BEHIND";
      w.moveMain("docs.txt", "docs changed again\n");
    };
    const { said, code, state } = await runLoop(w, gh, [5, 6], { hook });
    expect(updates(state).map((call) => call.split(" ")[1])).toEqual([
      "repos/o/r/pulls/5/update-branch",
      "repos/o/r/pulls/6/update-branch",
    ]);
    expect(said).not.toContainEqual(expect.stringMatching(/^keep-current: stopped/));
    expect(lastLines(said, 2)).toEqual([
      "  PR #5: skipped: auto-merge not enabled",
      "  PR #6: merged",
    ]);
    expect(code).toBe(1);
  });
});

describe("update refused", () => {
  it("422 expected head sha: skipped, the next PR is updated", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    const state = gh.read();
    state.refuse[5] =
      "gh: Validation Failed: expected head sha didn't match current head ref. (HTTP 422)";
    gh.write(state);
    const { said, code, state: after } = await runLoop(w, gh, [5, 6]);
    expect(updates(after)).toHaveLength(2);
    expect(lastLines(said, 2)).toEqual([
      `  PR #5: skipped: someone pushed to it: GitHub refused to update PR #5: its head is no longer ${short(state.views[5].headRefOid)} (gh: Validation Failed: expected head sha didn't match current head ref. (HTTP 422))`,
      "  PR #6: merged",
    ]);
    expect(code).toBe(1);
  });

  it("403: the run stops naming the permission; the next PR is not reached", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    const state = gh.read();
    state.refuse[5] = "gh: Resource not accessible by integration (HTTP 403)";
    gh.write(state);
    const { said, code, state: after } = await runLoop(w, gh, [5, 6]);
    expect(updates(after)).toHaveLength(1);
    expect(reads(after, 6)).toEqual([]);
    expect(said).toContain(
      'keep-current: stopped: GitHub refused to update PR #5 (gh: Resource not accessible by integration (HTTP 403)); the acting identity may not update branches: an App needs Pull requests and Contents: Read and write (the owner grants them, checklist on #29); until then the owner clicks "Update branch"',
    );
    expect(lastLines(said, 2)).toEqual([
      "  PR #5: still waiting: not updated",
      "  PR #6: still waiting: not reached",
    ]);
    expect(code).toBe(1);
  });

  it("updateVerdict: accepted, 422, 403, another refusal", () => {
    const at = { pr: 5, head: "a".repeat(40) };
    expect(updateVerdict({ ...at, code: 0, out: "" })).toEqual({ action: "moved" });
    expect(updateVerdict({ ...at, code: 1, out: "gh: expected head sha (HTTP 422)" }).action).toBe(
      "skip",
    );
    expect(updateVerdict({ ...at, code: 1, out: "gh: Forbidden (HTTP 403)" }).action).toBe("stop");
    expect(updateVerdict({ ...at, code: 1, out: "gh: merge conflict (HTTP 422)" })).toEqual({
      action: "skip",
      reason: "GitHub refused to update PR #5 (gh: merge conflict (HTTP 422))",
    });
  });
});

describe("writes only update-branch", () => {
  it("over every open PR (qualifying, left alone, re-ship): the only write is the qualifying PR's update; no push", async () => {
    const w = world();
    const gh = github(w, {
      3: { name: "docs/three", files: { "three.txt": "3\n" } },
      5: { name: "agent/5-five", files: { "a.txt": lineAt(0, "ONE") } },
      7: { name: "agent/7-seven", files: { "seven.txt": "7\n" } },
    });
    w.moveMain("a.txt", lineAt(1, "TWO"));
    const refs = w.refs();
    const { said, code, state } = await runLoop(w, gh, []);
    const writes = state.calls.filter((call) => WRITES.test(call));
    expect(writes).toEqual([
      expect.stringMatching(
        /^api repos\/o\/r\/pulls\/7\/update-branch -X PUT -f expected_head_sha=[0-9a-f]{40}$/,
      ),
    ]);
    expect(w.calls.filter((call) => /^push\b/.test(call))).toEqual([]);
    // origin changed only by the stub's update of PR #7's branch.
    const changed = w
      .refs()
      .split("\n")
      .filter((ref) => !refs.split("\n").includes(ref));
    expect(changed).toEqual([`refs/heads/agent/7-seven ${state.views[7].headRefOid}`]);
    expect(lastLines(said, 4)).toEqual([
      "keep-current: 1 merged, 1 skipped, 0 still waiting, 1 left alone",
      "  PR #3: left alone: not a ticket branch (docs/three)",
      "  PR #5: skipped: behind main, and main changed a.txt next to its change: its agent re-ships",
      "  PR #7: merged",
    ]);
    expect(code).toBe(1);
  });
});

const RED = {
  number: 9,
  title: "main is red: 1234567",
  labels: [{ name: "main-red" }],
  author: { login: "app/github-actions", is_bot: true },
};

describe("main turns red", () => {
  it("a main-red issue CI filed while the first PR's checks run: no second update, the second PR is never read", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    const hook = (state, ticks) => {
      if (ticks !== 2) return;
      state.redIssues = [RED];
      w.moveMain("docs.txt", "docs changed again\n");
      state.views[5].mergeStateStatus = "BEHIND";
    };
    const { said, code, state } = await runLoop(w, gh, [5, 6], { hook });
    expect(updates(state)).toHaveLength(1);
    expect(reads(state, 6)).toEqual([]);
    expect(said).toContain("keep-current: stopped: main is red (#9): fix main first");
    expect(lastLines(said, 2)).toEqual([
      "  PR #5: still waiting: not moved on: main is red",
      "  PR #6: still waiting: not reached",
    ]);
    expect(code).toBe(1);
  });
});

describe("limits", () => {
  it("checks that stay pending: still waiting after 25 min", async () => {
    const w = world();
    const sim = { round: [PENDING] };
    const gh = github(w, { 5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim } });
    const { said, code, clock } = await runLoop(w, gh, [5], { warp: 30 });
    expect(said.at(-1)).toMatch(
      /^ {2}PR #5: still waiting: required checks on [0-9a-f]{7} not green after 25 min$/,
    );
    expect(CHECKS_LIMIT_MS).toBe(25 * 60_000);
    expect(clock).toBeGreaterThan(CHECKS_LIMIT_MS);
    expect(clock).toBeLessThan(PR_LIMIT_MS);
    expect(code).toBe(1);
  });

  it("green but not merged: still waiting 15 min after its checks went green", async () => {
    const w = world();
    const sim = { noMerge: true, round: [PENDING, GREEN] };
    const gh = github(w, { 5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim } });
    const { said, code } = await runLoop(w, gh, [5], { warp: 30 });
    expect(said.at(-1)).toBe(
      "  PR #5: still waiting: not merged 15 min after its checks went green: open review threads or a missing check block it",
    );
    expect(code).toBe(1);
  });

  it("a PR GitHub keeps reporting behind with main already in it: still waiting at 60 min", async () => {
    const w = world();
    const gh = github(w, { 5: { name: "agent/5-five", files: { "five.txt": "5\n" } } });
    // GitHub lags: main is in the head already, but it still says BEHIND.
    const state = gh.read();
    git(w.github, "fetch", "-q", "origin");
    git(w.github, "checkout", "-q", "--detach", state.views[5].headRefOid);
    git(w.github, "merge", "-q", "--no-edit", "origin/main");
    git(w.github, "push", "-q", "origin", "HEAD:refs/heads/agent/5-five");
    state.views[5].headRefOid = git(w.github, "rev-parse", "HEAD");
    state.reviews[5] = approved(state.views[5].headRefOid);
    gh.write(state);
    const { said, code, clock, state: after } = await runLoop(w, gh, [5], { warp: 30 });
    expect(updates(after)).toEqual([]);
    expect(said.at(-1)).toBe("  PR #5: still waiting: not merged within 60 min");
    expect(clock).toBeGreaterThanOrEqual(PR_LIMIT_MS);
    expect(code).toBe(1);
  });

  it("a run at 3 h stops before its next read: the PR in work and the next one still waiting", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim: { noMerge: true } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    let callsAtLimit;
    const hook = (state, ticks, clock) => {
      if (ticks !== 8) return 0;
      callsAtLimit = state.calls.length;
      return RUN_LIMIT_MS - clock;
    };
    const { said, code, state, clock } = await runLoop(w, gh, [5, 6], { hook });
    expect(clock).toBe(RUN_LIMIT_MS);
    expect(state.calls).toHaveLength(callsAtLimit);
    expect(reads(state, 6)).toEqual([]);
    expect(said).toContain("keep-current: stopped: the run reached its limit of 180 min");
    expect(lastLines(said, 2)).toEqual([
      "  PR #5: still waiting: the run reached its limit of 180 min",
      "  PR #6: still waiting: not reached",
    ]);
    expect(code).toBe(1);
  });
});

describe("signal", () => {
  it("a SIGTERM emitted on the process ends the live sleep at once and is reported", async () => {
    const before = process.listenerCount("SIGTERM");
    // Only this test's handler hears the emitted signal.
    expect(before).toBe(0);
    const ops = liveRunOps();
    try {
      expect(process.listenerCount("SIGTERM")).toBe(before + 1);
      const started = Date.now();
      const slept = ops.sleep(60_000);
      process.emit("SIGTERM", "SIGTERM");
      await slept;
      expect(Date.now() - started).toBeLessThan(5000);
      expect(ops.stopRequested()).toBe("SIGTERM");
      await ops.sleep(60_000);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      ops.close();
    }
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });

  it("a stop requested while the first PR waits: stopped, both PRs still waiting, no further gh call", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    let callsAtStop;
    const hook = (state, ticks) => {
      if (ticks === 2) callsAtStop = state.calls.length;
    };
    const { said, code, state } = await runLoop(w, gh, [5, 6], { hook, stopAt: 2 });
    expect(state.calls).toHaveLength(callsAtStop);
    expect(said).toContain("keep-current: stopped: SIGTERM");
    expect(lastLines(said, 3)).toEqual([
      "keep-current: 0 merged, 0 skipped, 2 still waiting, 0 left alone",
      "  PR #5: still waiting: the run stopped on SIGTERM",
      "  PR #6: still waiting: not reached",
    ]);
    expect(code).toBe(1);
  });

  it("a stop requested while the end-of-PR check waits for GitHub: the update is not judged early, the run stops", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" }, sim: { dismiss: true } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    let reviewsAtStop;
    const hook = (state, ticks) => {
      // Someone closes the PR 10 s after the update; the end-of-PR check waits for GitHub.
      if (ticks === 1) state.views[5].state = "CLOSED";
      if (ticks === 3) reviewsAtStop = state.calls.filter((c) => c.includes("/reviews")).length;
    };
    const { said, code, state } = await runLoop(w, gh, [5, 6], { hook, stopAt: 3 });
    expect(state.calls.filter((c) => c.includes("/reviews"))).toHaveLength(reviewsAtStop);
    expect(said).not.toContainEqual(expect.stringMatching(/GitHub dismissed/));
    expect(lastLines(said, 4)).toEqual([
      "keep-current: stopped: SIGTERM",
      "keep-current: 0 merged, 0 skipped, 2 still waiting, 0 left alone",
      "  PR #5: still waiting: update not confirmed: the run stopped on SIGTERM",
      "  PR #6: still waiting: not reached",
    ]);
    expect(code).toBe(1);
  });

  it("a stop requested right after a PR merged: the next PR is not reached and never read", async () => {
    const w = world();
    const gh = github(w, {
      5: { name: "agent/5-five", files: { "five.txt": "5\n" } },
      6: { name: "agent/6-six", files: { "six.txt": "6\n" } },
    });
    const stop = (said) => said.includes("keep-current: PR #5: merged");
    const { said, code, state } = await runLoop(w, gh, [5, 6], { stop });
    expect(reads(state, 6)).toEqual([]);
    expect(lastLines(said, 4)).toEqual([
      "keep-current: stopped: SIGTERM",
      "keep-current: 1 merged, 0 skipped, 1 still waiting, 0 left alone",
      "  PR #5: merged",
      "  PR #6: still waiting: not reached",
    ]);
    expect(code).toBe(1);
  });
});

describe("read failures", () => {
  it("a failed read is said and read again after 15 s (#190); a PR GitHub does not know is skipped at once", async () => {
    const w = world();
    const gh = github(w, { 5: { name: "agent/5-five", files: { "five.txt": "5\n" } } });
    const state = gh.read();
    state.failReads[5] = 1;
    gh.write(state);
    const { said, code, clock } = await runLoop(w, gh, [404, 5]);
    expect(said).toContain(
      "keep-current: PR #5: gh pr view 5 -R o/r --json number,state,isDraft,baseRefName,headRefName,headRefOid,isCrossRepository,reviewDecision,autoMergeRequest,mergeStateStatus failed: error connecting to api.github.com; reading again in 15 s",
    );
    expect(clock).toBeGreaterThanOrEqual(15_000);
    expect(lastLines(said, 2)).toEqual([
      "  PR #404: skipped: GitHub knows no PR #404 in o/r",
      "  PR #5: merged",
    ]);
    expect(code).toBe(1);
  });
});

describe("summary and exit code", () => {
  it("viewVerdict and checksVerdict: merged, closed, back to select; green, red, cancelled waits, timeout", () => {
    const view = { state: "OPEN", mergeStateStatus: "BLOCKED", headRefOid: "h" };
    expect(viewVerdict(view, "h")).toBe(null);
    expect(viewVerdict({ ...view, mergeStateStatus: "UNKNOWN" }, "h")).toBe(null);
    expect(viewVerdict({ ...view, state: "MERGED" }, "h")).toBe("merged");
    expect(viewVerdict({ ...view, state: "CLOSED" }, "h")).toBe("closed");
    expect(viewVerdict({ ...view, mergeStateStatus: "BEHIND" }, "h")).toBe("select");
    expect(viewVerdict({ ...view, mergeStateStatus: "DIRTY" }, "h")).toBe("select");
    expect(viewVerdict(view, "other")).toBe("select");
    expect(checksVerdict(GREEN, 0)).toEqual({ action: "green" });
    const red = [GREEN[0], { name: "gate-exec", bucket: "fail" }, CANCELLED[0]];
    expect(checksVerdict(red, 0)).toEqual({ action: "red", name: "gate-exec" });
    expect(checksVerdict(CANCELLED, CHECKS_LIMIT_MS)).toEqual({ action: "wait" });
    expect(checksVerdict([], 0)).toEqual({ action: "wait" });
    expect(checksVerdict(PENDING, CHECKS_LIMIT_MS + 1)).toEqual({ action: "timeout" });
  });

  it("counts every kind; exit 0 only when every PR that counts merged", () => {
    const results = [
      { n: 3, kind: "left", reason: "draft" },
      { n: 5, kind: "merged", reason: "" },
    ];
    expect(summaryLines(results)).toEqual([
      "keep-current: 1 merged, 0 skipped, 0 still waiting, 1 left alone",
      "  PR #3: left alone: draft",
      "  PR #5: merged",
    ]);
    expect(exitCode(results)).toBe(0);
    expect(exitCode([])).toBe(0);
    expect(exitCode([...results, { n: 6, kind: "waiting", reason: "not reached" }])).toBe(1);
    expect(exitCode([{ n: 6, kind: "skipped", reason: "draft" }])).toBe(1);
  });
});
