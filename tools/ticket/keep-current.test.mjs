// `keep-current --dry-run` (#325): the pure qualification (`qualify`), the #263 trial merge on a
// PR head with real git in temp repos (`catchUpOf`), and the command against a stub `gh` (the
// pattern of `tools/ticket/catch-up.test.mjs`) that logs every call.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { compileFunction } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeKey } from "../lib/change-key.mjs";
import { run } from "../lib/sh.mjs";
import { Refusal } from "./github.mjs";
import { catchUpOf, keepCurrent, keepCurrentArgs, qualify } from "./keep-current.mjs";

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

const OWNER = "AlxBiermann";
const REPO = "o/r";
const PREFIX = "agent/";
const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const OPTIONS = { codeOwner: OWNER, prefix: PREFIX, resolveThreads: true };
const GREEN = [
  { name: "gate", bucket: "pass" },
  { name: "gate-exec", bucket: "pass" },
  { name: "workflow-lint", bucket: "pass" },
];
const LINES = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

const review = (login, state, commit = HEAD) => ({ user: { login }, state, commit_id: commit });
const armedBy = (login) => ({ enabledAt: "now", enabledBy: { login } });

/** A PR that qualifies; `edit` changes its fields, `view` its view. */
function pr({ view = {}, ...edit } = {}) {
  return {
    view: {
      number: 12,
      state: "OPEN",
      isDraft: false,
      baseRefName: "main",
      headRefName: "agent/12-probe",
      headRefOid: HEAD,
      isCrossRepository: false,
      reviewDecision: "APPROVED",
      autoMergeRequest: armedBy(OWNER),
      mergeStateStatus: "CLEAN",
      ...view,
    },
    reviews: [review("github-actions[bot]", "APPROVED"), review(OWNER, "APPROVED")],
    unresolvedThreads: 0,
    checks: GREEN,
    mergeState: "CLEAN",
    catchUp: { action: "wait" },
    ...edit,
  };
}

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
  // more per such call, which may still write into a world `afterEach` is removing (#670, #671).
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

/**
 * A bare `origin` with `main` (`a.txt`, `docs.txt`), the checkout the command runs in (`local`,
 * on main, cloned before any PR branch exists), a clone that pushes PR branches (`author`) and one
 * that moves main (`seed`). `ops`: the command's git, logged.
 */
function world() {
  const dir = mkdtempSync(join(tmpdir(), "aletha-keep-current-"));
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
  const local = join(dir, "local");
  git(dir, "clone", "-q", origin, local);
  const author = join(dir, "author");
  git(dir, "clone", "-q", origin, author);
  const calls = [];
  const ops = {
    root: local,
    git: (args) => {
      calls.push(args.join(" "));
      return run("git", args, { cwd: local });
    },
    sleep: () => {},
    fetch: () => git(local, "fetch", "-q", "origin"),
  };
  return {
    dir,
    local,
    ops,
    calls,
    /** Pushes branch `name` from main with `files` written; `files` maps path → content. */
    branch(name, files) {
      git(author, "fetch", "-q", "origin");
      git(author, "checkout", "-q", "-B", name, "origin/main");
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(author, path)), { recursive: true });
        writeFileSync(join(author, path), content);
      }
      git(author, "add", "-A");
      git(author, "commit", "-qm", name);
      git(author, "push", "-q", "-f", "origin", name);
      return git(author, "rev-parse", "HEAD");
    },
    /** The change key of `name` against origin/main, as the branch's own checkout records it. */
    keyOf(name) {
      git(author, "checkout", "-q", name);
      return changeKey(author);
    },
    moveMain(path, content) {
      git(seed, "pull", "-q", "--ff-only", "origin", "main");
      writeFileSync(join(seed, path), content);
      git(seed, "commit", "-qam", `main: ${path}`);
      git(seed, "push", "-q", "origin", "main");
    },
    snapshot: () => ({
      head: git(local, "rev-parse", "HEAD"),
      branches: git(local, "for-each-ref", "refs/heads"),
      status: git(local, "status", "--porcelain=v1", "--untracked-files=all"),
      index: git(local, "ls-files", "--stage"),
      origin: git(origin, "for-each-ref"),
    }),
  };
}

const lineOne = (first) => `${[first, ...LINES.slice(1)].join("\n")}\n`;
const lineAt = (i, value) => `${LINES.map((line, at) => (at === i ? value : line)).join("\n")}\n`;

/** The verdict on branch `name` at `head` of world `w`, behind main and otherwise qualifying. */
function behindVerdict(w, name, head) {
  const view = { headRefName: name, headRefOid: head, mergeStateStatus: "BEHIND" };
  const reviews = [review(OWNER, "APPROVED", head)];
  const behind = pr({ view, reviews, mergeState: "BEHIND" });
  Object.defineProperty(behind, "catchUp", { get: () => catchUpOf(behind.view, 12, w.ops) });
  return qualify(behind, OPTIONS);
}

describe("qualifies: approved and armed by the code owner", () => {
  it("CLEAN and BLOCKED: up to date, would wait for its merge", () => {
    const waits = {
      qualifies: true,
      action: "wait",
      reason: "up to date: would wait for its merge",
    };
    expect(qualify(pr(), OPTIONS)).toEqual(waits);
    expect(qualify(pr({ mergeState: "BLOCKED" }), OPTIONS)).toEqual(waits);
  });

  it("pending and cancelled required checks, an unresolved thread the ruleset does not require resolving", () => {
    const pending = [{ name: "gate", bucket: "pending" }, ...GREEN.slice(1)];
    expect(qualify(pr({ checks: pending }), OPTIONS).qualifies).toBe(true);
    expect(qualify(pr({ checks: [] }), OPTIONS).qualifies).toBe(true);
    const cancelled = [{ name: "gate", bucket: "cancel" }];
    expect(qualify(pr({ checks: cancelled }), OPTIONS).qualifies).toBe(true);
    const threads = pr({ unresolvedThreads: 2 });
    expect(qualify(threads, { ...OPTIONS, resolveThreads: false }).qualifies).toBe(true);
  });

  it("the owner's login in another case, his approval after an earlier change request", () => {
    const reviews = [
      review(OWNER, "CHANGES_REQUESTED", OLD),
      review("alxbiermann", "APPROVED"),
      review(OWNER, "COMMENTED", OLD),
    ];
    const view = { autoMergeRequest: armedBy("ALXBIERMANN") };
    expect(qualify(pr({ reviews, view }), OPTIONS).qualifies).toBe(true);
  });

  it("BEHIND while main is already in its head (GitHub lags): would wait", () => {
    const lagging = pr({ mergeState: "BEHIND", catchUp: { action: "wait" } });
    expect(qualify(lagging, OPTIONS).action).toBe("wait");
  });

  it("BEHIND, main changed none of its files: would update (real git)", () => {
    const w = world();
    const head = w.branch("agent/12-probe", { "a.txt": lineOne("ONE") });
    w.moveMain("docs.txt", "docs changed on main\n");
    expect(behindVerdict(w, "agent/12-probe", head)).toEqual({
      qualifies: true,
      action: "update",
      reason: "behind main: would update",
    });
  });

  it("BEHIND, main changed another part of its file and the records hold its key: would update (real git trial merge)", () => {
    const w = world();
    w.branch("agent/12-probe", { "a.txt": lineOne("ONE") });
    const key = w.keyOf("agent/12-probe");
    const head = w.branch("agent/12-probe", {
      "a.txt": lineOne("ONE"),
      ".aletha/evidence/12/evidence.json": JSON.stringify({ runs: [{ changeHash: key }] }),
      ".aletha/evidence/12/review.json": JSON.stringify({ changedHash: key }),
    });
    w.moveMain("a.txt", lineAt(9, "TEN"));
    expect(behindVerdict(w, "agent/12-probe", head).reason).toBe("behind main: would update");
  });

  it("BEHIND, the review holds its key but the bundle at its head is no JSON: its agent re-ships (real git)", () => {
    const w = world();
    w.branch("agent/12-probe", { "a.txt": lineOne("ONE") });
    const key = w.keyOf("agent/12-probe");
    const head = w.branch("agent/12-probe", {
      "a.txt": lineOne("ONE"),
      ".aletha/evidence/12/evidence.json": "{",
      ".aletha/evidence/12/review.json": JSON.stringify({ changedHash: key }),
    });
    w.moveMain("a.txt", lineAt(9, "TEN"));
    expect(behindVerdict(w, "agent/12-probe", head).action).toBe("agent");
  });

  it("BEHIND, but a record at its head holds another key: its agent re-ships (real git)", () => {
    const w = world();
    const head = w.branch("agent/12-probe", {
      "a.txt": lineOne("ONE"),
      ".aletha/evidence/12/review.json": JSON.stringify({ changedHash: "f".repeat(64) }),
    });
    w.moveMain("a.txt", lineAt(9, "TEN"));
    expect(behindVerdict(w, "agent/12-probe", head)).toEqual({
      qualifies: true,
      action: "agent",
      reason: "behind main, and main changed a.txt next to its change: its agent re-ships",
    });
  });

  it("BEHIND, main changed a line next to its change: its agent re-ships (real git)", () => {
    const w = world();
    const head = w.branch("agent/12-probe", { "a.txt": lineOne("ONE") });
    w.moveMain("a.txt", lineAt(1, "TWO"));
    const verdict = behindVerdict(w, "agent/12-probe", head);
    expect(verdict.action).toBe("agent");
    expect(verdict.reason).toBe(
      "behind main, and main changed a.txt next to its change: its agent re-ships",
    );
  });
});

const NO_APPROVAL = `no approval by @${OWNER} at its head aaaaaaa`;
const LEFT_ALONE = [
  ["a closed PR", pr({ view: { state: "CLOSED" } }), "not open (CLOSED)"],
  ["a merged PR", pr({ view: { state: "MERGED" } }), "not open (MERGED)"],
  ["a draft", pr({ view: { isDraft: true } }), "draft"],
  ["base other than main", pr({ view: { baseRefName: "next" } }), "base is next, not main"],
  [
    "a cross-repository head",
    pr({ view: { isCrossRepository: true } }),
    "not a ticket branch (agent/12-probe)",
  ],
  [
    "a branch outside branchPrefix",
    pr({ view: { headRefName: "feature/12-probe" } }),
    "not a ticket branch (feature/12-probe)",
  ],
  [
    "a prefix branch without an issue number",
    pr({ view: { headRefName: "agent/probe" } }),
    "not a ticket branch (agent/probe)",
  ],
  [
    "an approval by github-actions[bot] only",
    pr({ reviews: [review("github-actions[bot]", "APPROVED")] }),
    NO_APPROVAL,
  ],
  [
    "an approval by AlxBiermann-bot",
    pr({ reviews: [review("AlxBiermann-bot", "APPROVED")] }),
    NO_APPROVAL,
  ],
  [
    "an approval by AlxBiermann[bot]",
    pr({ reviews: [review("AlxBiermann[bot]", "APPROVED")] }),
    NO_APPROVAL,
  ],
  [
    "the owner's approval at an older commit",
    pr({ reviews: [review(OWNER, "APPROVED", OLD)] }),
    NO_APPROVAL,
  ],
  [
    "the owner's APPROVED followed by his CHANGES_REQUESTED",
    pr({ reviews: [review(OWNER, "APPROVED"), review(OWNER, "CHANGES_REQUESTED")] }),
    NO_APPROVAL,
  ],
  [
    "the owner's approval dismissed",
    pr({ reviews: [review(OWNER, "APPROVED"), review(OWNER, "DISMISSED")] }),
    NO_APPROVAL,
  ],
  [
    "reviewDecision not APPROVED despite the owner's review",
    pr({ view: { reviewDecision: "REVIEW_REQUIRED" } }),
    NO_APPROVAL,
  ],
  ["no auto-merge", pr({ view: { autoMergeRequest: null } }), "auto-merge not enabled"],
  [
    "auto-merge without enabledBy",
    pr({ view: { autoMergeRequest: { enabledAt: "now", enabledBy: null } } }),
    `auto-merge enabled by an unknown login, not @${OWNER}`,
  ],
  [
    "auto-merge enabled by app/trellis-ai-workflow-agent",
    pr({ view: { autoMergeRequest: armedBy("app/trellis-ai-workflow-agent") } }),
    `auto-merge enabled by @app/trellis-ai-workflow-agent, not @${OWNER}`,
  ],
  [
    "auto-merge enabled by app/AlxBiermann",
    pr({ view: { autoMergeRequest: armedBy("app/AlxBiermann") } }),
    `auto-merge enabled by @app/AlxBiermann, not @${OWNER}`,
  ],
  [
    "an unresolved thread while the ruleset requires resolution",
    pr({ unresolvedThreads: 1 }),
    "1 unresolved review thread: its agent resolves them",
  ],
  [
    "a failed required check",
    pr({ checks: [GREEN[0], { name: "gate-exec", bucket: "fail" }, GREEN[2]] }),
    "required check gate-exec failed: its agent re-ships",
  ],
  ["DIRTY", pr({ mergeState: "DIRTY" }), "conflicts with main: its agent re-ships"],
];

describe("left alone, with the first reason that applies", () => {
  it.each(LEFT_ALONE)("%s", (_, input, reason) => {
    expect(qualify(input, OPTIONS)).toEqual({ qualifies: false, action: "leave", reason });
  });

  it("a PR failing several rules names only the first; later fields are never read", () => {
    const unread = (name) => () => {
      throw new Error(`${name} read`);
    };
    const input = pr({ view: { isDraft: true, autoMergeRequest: null } });
    for (const name of ["reviews", "unresolvedThreads", "checks", "mergeState", "catchUp"]) {
      Object.defineProperty(input, name, { get: unread(name) });
    }
    expect(qualify(input, OPTIONS).reason).toBe("draft");
    const armedNot = pr({ view: { autoMergeRequest: null }, mergeState: "DIRTY" });
    expect(qualify(armedNot, OPTIONS).reason).toBe("auto-merge not enabled");
  });
});

// GitHub as the command sees it, from `state.json` next to the script: issues, PR views,
// reviews, threads, required checks and the rules of main. Every call is logged; an unknown one
// fails.
const STUB_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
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
if (args[0] === "issue" && args[1] === "list" && flag("--label") === "main-red") {
  done(0, JSON.stringify(state.redIssues));
}
if (args[0] === "pr" && args[1] === "list") {
  done(0, JSON.stringify(Object.keys(state.views).map((n) => ({ number: Number(n) }))));
}
if (args[0] === "pr" && args[1] === "view") {
  const view = state.views[args[2]];
  if (!view) done(1, "", "GraphQL: Could not resolve to a PullRequest");
  const shown = { ...view };
  if (state.unknownReads[args[2]] > 0) {
    state.unknownReads[args[2]] -= 1;
    shown.mergeStateStatus = "UNKNOWN";
  }
  done(0, JSON.stringify(pick(shown, flag("--json"))));
}
if (args[0] === "pr" && args[1] === "checks" && args.includes("--required")) {
  const checks = state.checks[args[2]] ?? [];
  if (checks.length === 0) done(1, "", "no required checks reported on the 'x' branch");
  done(0, JSON.stringify(checks));
}
const reviews = /^repos\\/o\\/r\\/pulls\\/(\\d+)\\/reviews\\?per_page=100$/.exec(args[2] ?? "");
if (args[0] === "api" && args[1] === "--paginate" && reviews) {
  done(0, (state.reviews[reviews[1]] ?? []).map((r) => JSON.stringify(r)).join("\\n"));
}
if (args[0] === "api" && args[1] === "repos/o/r/rules/branches/main?per_page=100") {
  done(0, JSON.stringify(state.rules));
}
if (args[0] === "api" && args[1] === "graphql") {
  const n = args.find((a) => a.startsWith("number=")).slice("number=".length);
  done(0, (state.threads[n] ?? []).join("\\n"));
}
done(1, "", "stub gh: unexpected call: " + args.join(" "));
`;

/** Installs the stub `gh` in world `w` with `state`; returns a reader of its state. */
function stubGh(w, state) {
  const bin = join(w.dir, "bin");
  mkdirSync(bin);
  stub.bin = bin;
  stub.script = STUB_GH.replace(/^#!.*\n/, "");
  const file = join(bin, "state.json");
  const initial = { redIssues: [], views: {}, unknownReads: {}, checks: {}, reviews: {} };
  const rules = [{ type: "pull_request", parameters: { required_review_thread_resolution: true } }];
  writeFileSync(file, JSON.stringify({ ...initial, rules, threads: {}, calls: [], ...state }));
  return () => JSON.parse(readFileSync(file, "utf8"));
}

const POLICY = { board: { repo: REPO }, branchPrefix: PREFIX, codeOwner: OWNER };
const IDENTITY = { kind: "shared", reason: "a test", tracker: "github-labels" };

/** Runs the command in world `w`; returns the printed lines, or the refusal as `{ error }`. */
function command(w, args, policy = POLICY) {
  const said = [];
  const ops = { ...w.ops, say: (line) => said.push(line) };
  delete ops.fetch;
  try {
    keepCurrent(args, { policy, identity: IDENTITY }, ops);
    return { said };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { said, error };
  }
}

/** The view of PR `n` from branch `name` at `head`, otherwise qualifying. */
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
    mergeStateStatus: "CLEAN",
    ...edit,
  };
}

const redIssue = (login, is_bot) => ({
  number: 7,
  title: "main is red: 1234567",
  labels: [{ name: "main-red" }],
  author: { login, is_bot },
});

describe("refuses before it reads a PR", () => {
  it("refuses while a main-red issue CI filed is open, naming it; no pr view", () => {
    const w = world();
    const read = stubGh(w, { redIssues: [redIssue("app/github-actions", true)] });
    const { error } = command(w, ["--dry-run"]);
    expect(error.message).toBe("main is red (#7): fix main first");
    expect(read().calls.some((call) => call.startsWith("pr view"))).toBe(false);
    expect(read().calls.some((call) => call.startsWith("pr list"))).toBe(false);
  });

  it("a main-red label on an issue a user opened refuses nothing", () => {
    const w = world();
    stubGh(w, { redIssues: [redIssue(OWNER, false)] });
    const { said, error } = command(w, ["--dry-run"]);
    expect(error).toBeUndefined();
    expect(said.at(-1)).toBe("keep-current: 0 of 0 PRs qualify");
  });

  it("refuses without a code owner in the policy; no gh call", () => {
    const w = world();
    const read = stubGh(w, {});
    const policy = { board: { repo: REPO }, branchPrefix: PREFIX };
    const { said, error } = command(w, ["--dry-run"], policy);
    expect(error.message).toBe(
      "keep-current acts only on the code owner's approvals, and .aletha/policy.json names no codeOwner",
    );
    expect(error.next).toBe("set codeOwner in .aletha/policy.json");
    expect(said).toEqual([]);
    expect(read().calls).toEqual([]);
  });

  it("refuses an argument that is no PR number; --dry-run only selects the mode", () => {
    expect(keepCurrentArgs([])).toEqual({ numbers: [], dryRun: false });
    expect(() => keepCurrentArgs(["--dry-run", "#5"])).toThrow('unknown argument "#5"');
    expect(() => keepCurrentArgs(["--apply"])).toThrow('unknown argument "--apply"');
    expect(keepCurrentArgs(["5", "--dry-run", "3", "5"])).toEqual({
      numbers: [5, 3],
      dryRun: true,
    });
  });
});

const FORBIDDEN =
  /\bPUT\b|\bPOST\b|\bPATCH\b|\bDELETE\b|mutation|pr merge|pr review|pr edit|issue edit/;

/**
 * World `w` with five PRs; main changed `docs.txt` and line 10 of `a.txt`. #5 changes line 1 of
 * `a.txt` (behind; the trial merge keeps its key: would update; its merge state reads UNKNOWN
 * twice), #6 line 8 (behind; main changed a line next to it: its agent re-ships), #3 is from a
 * non-ticket branch, #9 a draft, #8 has an unresolved thread.
 */
function fivePrs(w) {
  const head5 = w.branch("agent/5-five", { "a.txt": lineOne("ONE") });
  const head6 = w.branch("agent/6-six", { "a.txt": lineAt(7, "EIGHT") });
  const head8 = w.branch("agent/8-eight", { "eight.txt": "8\n" });
  const head9 = w.branch("agent/9-nine", { "nine.txt": "9\n" });
  const head3 = w.branch("docs/three", { "three.txt": "3\n" });
  w.moveMain("docs.txt", "docs changed on main\n");
  w.moveMain("a.txt", lineAt(9, "TEN"));
  const approved = (head) => [review(OWNER, "APPROVED", head)];
  return stubGh(w, {
    views: {
      9: viewOf(9, "agent/9-nine", head9, { isDraft: true }),
      3: viewOf(3, "docs/three", head3),
      8: viewOf(8, "agent/8-eight", head8),
      6: viewOf(6, "agent/6-six", head6, { mergeStateStatus: "BEHIND" }),
      5: viewOf(5, "agent/5-five", head5, { mergeStateStatus: "BEHIND" }),
    },
    unknownReads: { 5: 2 },
    reviews: { 5: approved(head5), 6: approved(head6), 8: approved(head8) },
    checks: { 5: GREEN, 6: GREEN, 8: GREEN },
    threads: { 8: ["true", "false"] },
  });
}

describe("dry run: reads only, in a fixed order", () => {
  it("without numbers: oldest PR first, one line each, the count last; no write call, the checkout as before", () => {
    const w = world();
    const read = fivePrs(w);
    const before = w.snapshot();
    const { said, error } = command(w, ["--dry-run"]);
    expect(error).toBeUndefined();
    expect(said).toEqual([
      "keep-current: acting as the shared login (a test)",
      "PR #3: not a ticket branch (docs/three)",
      "PR #5 (#5): behind main: would update",
      "PR #6 (#6): behind main, and main changed a.txt next to its change: its agent re-ships",
      "PR #8 (#8): 1 unresolved review thread: its agent resolves them",
      "PR #9 (#9): draft",
      "keep-current: 2 of 5 PRs qualify",
    ]);
    const calls = read().calls;
    expect(calls.filter((call) => FORBIDDEN.test(call))).toEqual([]);
    expect(calls.filter((call) => call.includes("rules/branches/main"))).toHaveLength(1);
    expect(calls.filter((call) => call.endsWith("--json mergeStateStatus"))).toHaveLength(2);
    expect(w.calls.filter((call) => /^push\b/.test(call))).toEqual([]);
    expect(w.calls.filter((call) => /^fetch\b/.test(call))).toEqual(["fetch origin"]);
    expect(w.snapshot()).toEqual(before);
  });

  it("a given list keeps its order, each PR once", () => {
    const w = world();
    const read = fivePrs(w);
    const before = w.snapshot();
    const { said } = command(w, ["--dry-run", "9", "5", "3", "9"]);
    expect(said.slice(1)).toEqual([
      "PR #9 (#9): draft",
      "PR #5 (#5): behind main: would update",
      "PR #3: not a ticket branch (docs/three)",
      "keep-current: 1 of 3 PRs qualify",
    ]);
    const calls = read().calls;
    expect(calls.some((call) => call.startsWith("pr list"))).toBe(false);
    expect(calls.filter((call) => FORBIDDEN.test(call))).toEqual([]);
    expect(w.snapshot()).toEqual(before);
  });

  it("a read that fails stops the whole run and prints no PR line", () => {
    const w = world();
    fivePrs(w);
    // The one test of this file with `gh` as a process on PATH: reads, then a failing one.
    ghAsProcess();
    const { said, error } = command(w, ["--dry-run", "3", "404"]);
    expect(error).toBeInstanceOf(Refusal);
    expect(error.message).toMatch(/^gh pr view 404 -R o\/r --json number,state/);
    expect(said).toEqual(["keep-current: acting as the shared login (a test)"]);
  });
});
