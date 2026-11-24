// `disarmAutoMerge` and `cancelAutoMerge` (#264) against a stub `gh` first on PATH that keeps the
// PR's auto-merge request in a state file and logs every call. The clock is fake: no test sleeps.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DISARM_READ_MS, cancelAutoMerge, disarmAutoMerge } from "./disarm.mjs";
import { Refusal } from "./github.mjs";
import { CANCEL_REASONS } from "./plan.mjs";

const REPO = "o/r";
const PR = 12;
const OWNER = "AlxBiermann";
const VIEW = `pr view ${PR} -R ${REPO} --json autoMergeRequest`;
const DISABLE = `pr merge ${PR} -R ${REPO} --disable-auto`;
const OFFLINE = "error connecting to api.github.com";

// GitHub as far as the cancel sees it: `pr view --json autoMergeRequest` (the next `viewErrors`
// views fail) and `pr merge --disable-auto` (fails with `disableFails`). An unknown call fails.
const STUB_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const file = path.join(__dirname, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
state.calls.push(args.join(" "));
const done = (code, out, err) => {
  fs.writeFileSync(file, JSON.stringify(state));
  if (out) process.stdout.write(out + "\\n");
  if (err) process.stderr.write(err + "\\n");
  process.exit(code);
};
if (args[0] === "pr" && args[1] === "view" && args.includes("autoMergeRequest")) {
  if (state.viewErrors > 0) {
    state.viewErrors -= 1;
    done(1, "", ${JSON.stringify(OFFLINE)});
  }
  done(0, JSON.stringify({ autoMergeRequest: state.request }));
}
if (args[0] === "pr" && args[1] === "merge" && args.includes("--disable-auto")) {
  if (state.disableFails) done(1, "", "GraphQL: the merge box is busy (disablePullRequestAutoMerge)");
  state.request = null;
  done(0);
}
done(1, "", "stub gh: unexpected call: " + args.join(" "));
`;

const armedBy = (login, isBot = false) => ({
  enabledAt: "2026-11-23T18:43:02Z",
  mergeMethod: "SQUASH",
  enabledBy: { login, is_bot: isBot },
});

let dir;
let stateFile;

/** Writes the stub's state: the PR's `request` and the failures to play. */
function github({ request, viewErrors = 0, disableFails = false }) {
  writeFileSync(stateFile, JSON.stringify({ request, viewErrors, disableFails, calls: [] }));
}

const stub = () => JSON.parse(readFileSync(stateFile, "utf8"));

/** The ops of a cancel: a fake clock that a sleep moves, and the lines said. */
function opsOf() {
  const record = { said: [], clock: 0 };
  const ops = {
    sleep: (ms) => (record.clock += ms),
    now: () => record.clock,
    say: (line) => record.said.push(line),
  };
  return { ops, record };
}

function shipCancel(reason = CANCEL_REASONS.reship) {
  return { command: "ship", repo: REPO, pr: PR, reason, codeOwner: OWNER };
}

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(GIT|GH|TRELLIS)_/.test(key)) vi.stubEnv(key, undefined);
  }
  dir = mkdtempSync(join(tmpdir(), "trellis-disarm-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), STUB_GH);
  chmodSync(join(bin, "gh"), 0o755);
  stateFile = join(bin, "state.json");
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("cancelAutoMerge", () => {
  it("armed by the code owner: one read more than before, the cancel, and the line naming him and the next step", () => {
    github({ request: armedBy(OWNER) });
    const { ops, record } = opsOf();
    const outcome = cancelAutoMerge(shipCancel(), ops);
    expect(stub().calls).toEqual([VIEW, DISABLE]);
    expect(stub().request).toBeNull();
    expect(outcome).toEqual({ state: "cancelled", enabledBy: { login: OWNER, is_bot: false } });
    expect(record.said).toEqual([
      "ship: cancelled auto-merge on PR #12, enabled by the code owner @AlxBiermann: every ship cancels it before re-checking the change, and arms it again only on a PR that may merge automatically; @AlxBiermann enables it again after approving the new head",
    ]);
    expect(record.clock).toBe(0);
  });

  it("armed by the App: the line names the App and that ship arms it again", () => {
    github({ request: armedBy("app/trellis-ai-workflow-agent", true) });
    const { ops, record } = opsOf();
    cancelAutoMerge(shipCancel(CANCEL_REASONS.refused), ops);
    expect(stub().calls).toEqual([VIEW, DISABLE]);
    expect(record.said).toEqual([
      "ship: cancelled auto-merge on PR #12, enabled by the App app/trellis-ai-workflow-agent: ship stopped; nothing merges until the next ship; ship arms it again once the PR may merge by itself",
    ]);
  });

  it("nothing armed: the one read, no cancel call and no line", () => {
    github({ request: null });
    const { ops, record } = opsOf();
    const outcome = cancelAutoMerge(shipCancel("a human merges: anything"), ops);
    expect(stub().calls).toEqual([VIEW]);
    expect(outcome).toEqual({ state: "none" });
    expect(record.said).toEqual([]);
  });

  it("start: a failed read is read again with a start: line, then the start: line", () => {
    github({ request: armedBy("alxbiermann"), viewErrors: 1 });
    const { ops, record } = opsOf();
    const reason = CANCEL_REASONS.start;
    cancelAutoMerge({ command: "start", repo: REPO, pr: PR, reason, codeOwner: OWNER }, ops);
    expect(stub().calls).toEqual([VIEW, VIEW, DISABLE]);
    expect(record.clock).toBe(15_000);
    expect(record.said).toEqual([
      `start: gh pr view failed (${OFFLINE}); reading PR #12 again`,
      "start: cancelled auto-merge on PR #12, enabled by the code owner @alxbiermann: work resumes on it; @alxbiermann enables it again after approving the new head",
    ]);
  });

  it("reads that fail until the 30 s deadline: cancelled blind, said so, no refusal", () => {
    github({ request: armedBy(OWNER), viewErrors: 3 });
    const { ops, record } = opsOf();
    const outcome = cancelAutoMerge(shipCancel(), ops);
    expect(stub().calls).toEqual([VIEW, VIEW, VIEW, DISABLE]);
    expect(stub().request).toBeNull();
    expect(record.clock).toBe(DISARM_READ_MS);
    const cause = `could not read the auto-merge request of PR #12 within 30 s: gh pr view failed (${OFFLINE})`;
    expect(outcome).toEqual({ state: "unknown", error: cause });
    expect(record.said).toEqual([
      `ship: gh pr view failed (${OFFLINE}); reading PR #12 again`,
      `ship: gh pr view failed (${OFFLINE}); reading PR #12 again`,
      `ship: could not tell whether auto-merge was armed on PR #12: ${cause}; cancelled it in case it was: every ship cancels it before re-checking the change, and arms it again only on a PR that may merge automatically; if it was, @AlxBiermann enables it again after approving the new head`,
    ]);
  });

  it("reads that fail, then a blind cancel that fails on a PR without a request: as before #264, no cancel line", () => {
    github({ request: null, viewErrors: 3, disableFails: true });
    const { ops, record } = opsOf();
    expect(cancelAutoMerge(shipCancel(), ops)).toEqual({ state: "none" });
    expect(stub().calls).toEqual([VIEW, VIEW, VIEW, DISABLE, VIEW]);
    expect(record.said).toEqual([
      `ship: gh pr view failed (${OFFLINE}); reading PR #12 again`,
      `ship: gh pr view failed (${OFFLINE}); reading PR #12 again`,
    ]);
  });

  it("gh prints no autoMergeRequest field: cancelled blind and said so, without a retry", () => {
    github({ request: undefined });
    const { ops, record } = opsOf();
    const error = `gh ${VIEW} printed no autoMergeRequest`;
    expect(cancelAutoMerge(shipCancel(), ops)).toEqual({ state: "unknown", error });
    expect(stub().calls).toEqual([VIEW, DISABLE]);
    expect(record.said).toEqual([
      `ship: could not tell whether auto-merge was armed on PR #12: ${error}; cancelled it in case it was: every ship cancels it before re-checking the change, and arms it again only on a PR that may merge automatically; if it was, @AlxBiermann enables it again after approving the new head`,
    ]);
  });

  /** The refusal `cancelAutoMerge(shipCancel(), ops)` throws (fails the test when it returns). */
  function refusalOf(ops) {
    try {
      cancelAutoMerge(shipCancel(), ops);
    } catch (thrown) {
      return thrown;
    }
    throw new Error("expected a refusal");
  }

  it("a cancel that fails while the request is still there refuses, naming the PR", () => {
    github({ request: armedBy(OWNER), disableFails: true });
    const { ops, record } = opsOf();
    const error = refusalOf(ops);
    expect(error).toBeInstanceOf(Refusal);
    expect(error.message).toMatch(/^could not disable auto-merge on PR #12:\nGraphQL: /);
    expect(error.next).toBe(
      "disable auto-merge in the merge box of PR #12 on GitHub, then ship again",
    );
    expect(stub().calls).toEqual([VIEW, DISABLE, VIEW]);
    expect(record.said).toEqual([]);
  });

  it("reads that fail, then a blind cancel that fails while the request is still there: refuses as before #264", () => {
    github({ request: armedBy(OWNER), viewErrors: 3, disableFails: true });
    const { ops, record } = opsOf();
    const error = refusalOf(ops);
    expect(error).toBeInstanceOf(Refusal);
    expect(error.message).toMatch(/^could not disable auto-merge on PR #12:\nGraphQL: /);
    expect(stub().calls).toEqual([VIEW, VIEW, VIEW, DISABLE, VIEW]);
    expect(record.said).toHaveLength(2);
  });
});

describe("disarmAutoMerge", () => {
  it("the catch-up's disarm cancels and says nothing (catch-up prints its own line)", () => {
    github({ request: armedBy("app/trellis-ai-workflow-agent", true) });
    const { ops, record } = opsOf();
    const outcome = disarmAutoMerge({ repo: REPO, pr: PR }, ops);
    expect(outcome.state).toBe("cancelled");
    expect(stub().calls).toEqual([VIEW, DISABLE]);
    expect(record.said).toEqual([]);
  });
});
