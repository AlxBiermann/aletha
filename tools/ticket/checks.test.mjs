// `ship`'s check waits (#190) against a stub `gh` that answers from a script per call kind, and a
// fake clock: no test sleeps. A failed read (network error, 5xx) is no failed check: only the check
// list decides one.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appActor } from "./actor.mjs";
import { waitForChecks, waitForProtectedCheck } from "./checks.mjs";
import { ArmedRefusal, Refusal, useActor } from "./github.mjs";
import { shipPlan } from "./plan.mjs";
import { RETRY_PAUSE_MS } from "./wait.mjs";

const REPO = "o/r";
const PR = 12;
const SHA = "a".repeat(40);
const MINUTE = 60 * 1000;
// The incident on PR #187 (2026-11-22), the address masked.
const NETWORK =
  'Post "https://api.github.com/graphql": read tcp 192.0.2.10:50123->140.82.112.6:443: read: can\'t assign requested address';
const BAD_GATEWAY = "gh: Bad Gateway (HTTP 502)";

// Answers by call kind from `state.script[kind]`: the first answer is used up while more remain, the
// last one repeats. Every call is logged; an unknown one fails.
const STUB_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const file = path.join(__dirname, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
state.calls.push(args.join(" "));
const kind =
  args[0] === "pr" && args[1] === "view" ? "view"
  : args[0] === "pr" && args[1] === "checks" && args.includes("--watch") ? "watch"
  : args[0] === "pr" && args[1] === "checks" && args.includes("--json") ? "list"
  : args[0] === "api" ? "api"
  : args[0] === "run" && args[1] === "view" ? "run"
  : null;
const queue = kind && state.script[kind];
const answer = queue && queue.length > 1 ? queue.shift() : queue && queue[0];
fs.writeFileSync(file, JSON.stringify(state));
if (!answer) {
  process.stderr.write("stub gh: unexpected call: " + args.join(" ") + "\\n");
  process.exit(1);
}
if (answer.out) process.stdout.write(answer.out + "\\n");
if (answer.err) process.stderr.write(answer.err + "\\n");
process.exit(answer.code ?? 0);
`;

const ok = (value) => ({ out: typeof value === "string" ? value : JSON.stringify(value) });
const fail = (err, out = "") => ({ code: 1, out, err });
const head = ok({ headRefOid: SHA });
const checks = (...buckets) =>
  ok(buckets.map((bucket, i) => ({ name: `check-${i + 1}`, bucket, link: "" })));
// What `gh pr checks --watch` printed before it died: the table of two pending checks.
const PENDING_TABLE = "check-1\tpending\t0\ncheck-2\tpending\t0";

let dir;
let stateFile;

function script(answers) {
  writeFileSync(stateFile, JSON.stringify({ script: answers, calls: [] }));
}

const calls = () => JSON.parse(readFileSync(stateFile, "utf8")).calls;

/** A fake clock: `sleep` advances it by `tick` (default: the pause asked for) and records the pause. */
function opsWith({ tick } = {}) {
  const record = { said: [], sleeps: [], clock: 0 };
  const ops = {
    sleep: (ms) => {
      record.sleeps.push(ms);
      record.clock += tick ?? ms;
    },
    now: () => record.clock,
    say: (line) => record.said.push(line),
  };
  return { ops, record };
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

const watchOf = (overrides = {}) => ({
  repo: REPO,
  pr: PR,
  sha: SHA,
  required: false,
  armed: true,
  ...overrides,
});

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(GIT|GH|ALETHA)_/.test(key)) vi.stubEnv(key, undefined);
  }
  dir = mkdtempSync(join(tmpdir(), "aletha-checks-"));
  writeFileSync(join(dir, "gh"), STUB_GH);
  chmodSync(join(dir, "gh"), 0o755);
  stateFile = join(dir, "state.json");
  vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH}`);
});

afterEach(() => {
  useActor(() => null);
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

// The App's token refresh as the worker reports a mint that got no answer from GitHub (#220).
const MINT_NETWORK = "POST /app/installations/1/access_tokens: request failed (ECONNRESET)";
const MINT_FAILED = `gh pr checks must act as the GitHub App, but no installation token could be minted: ${MINT_NETWORK}`;

/** Acts as a stub App whose mint fails with `MINT_NETWORK` on the calls `failing(i)` names (from 1). */
function actAsApp(failing) {
  let mints = 0;
  const tokens = () => {
    mints += 1;
    if (failing(mints)) throw new Error(MINT_NETWORK);
    return { token: "app-token-for-tests", slug: "probe-app", appId: 42 };
  };
  useActor(() => appActor({ configPath: "/cfg/app.json", tokens }));
}

describe("waitForChecks: token refresh (#220)", () => {
  it("token refresh fails once on a network error while watching: one retry line, green, nothing disarmed", () => {
    script({ view: [head], watch: [ok("all checks passed")], list: [checks("pass", "pass")] });
    actAsApp((mint) => mint === 2); // 1: gh pr view, 2: the first watch
    const { ops, record } = opsWith();
    expect(waitForChecks(watchOf(), ops)).toBeUndefined();
    expect(record.said).toEqual([
      `ship: gh pr checks failed without a failed check (${MINT_FAILED}); watching again`,
    ]);
    expect(record.sleeps).toEqual([RETRY_PAUSE_MS]);
    expect(calls().filter((call) => call.includes("--watch"))).toHaveLength(1);
    expect(calls().some((call) => call.includes("--disable-auto"))).toBe(false);
  });

  it("token refresh keeps failing until the deadline: the PR stays armed, never disarmed", () => {
    script({ view: [head], watch: [ok("all checks passed")], list: [checks("pending")] });
    actAsApp((mint) => mint > 1);
    const { ops, record } = opsWith({ tick: 5 * MINUTE });
    const error = thrown(() => waitForChecks(watchOf(), ops));
    expect(error).toBeInstanceOf(ArmedRefusal);
    expect(error.message).toBe(
      `could not read the checks of PR #${PR} within 15 min: gh pr checks failed without a failed check (${MINT_FAILED})`,
    );
    expect(record.said).toHaveLength(3);
    expect(calls()).toEqual([`pr view ${PR} -R ${REPO} --json headRefOid`]);
    const plan = shipPlan({ hits: [], armed: true, refused: true, keepArmed: true });
    expect(plan).toMatchObject({ disarm: false, status: "In review" });
  });
});

describe("waitForChecks: watch call failure (#190)", () => {
  it("the incident: the watch dies on a network error while two checks are pending, then succeeds", () => {
    script({
      view: [head],
      watch: [fail(NETWORK, PENDING_TABLE), ok("all checks passed")],
      list: [checks("pending", "pending"), checks("pass", "pass")],
    });
    const { ops, record } = opsWith();
    expect(waitForChecks(watchOf(), ops)).toBeUndefined();
    expect(record.said).toEqual([
      `ship: gh pr checks failed without a failed check (${NETWORK}); watching again`,
    ]);
    expect(record.sleeps).toEqual([RETRY_PAUSE_MS]);
    expect(calls().filter((call) => call.includes("--watch"))).toHaveLength(2);
  });

  it("the watch ends green but the list call fails once: read again, green", () => {
    script({
      view: [head],
      watch: [ok("all checks passed")],
      list: [fail(BAD_GATEWAY), checks("pass", "skipping")],
    });
    const { ops, record } = opsWith();
    expect(waitForChecks(watchOf(), ops)).toBeUndefined();
    expect(record.said).toEqual([
      `ship: gh pr checks failed without a failed check (${BAD_GATEWAY}); watching again`,
    ]);
  });

  it("the watch fails and the list shows a failed check: that check is named, the refusal disarms", () => {
    script({
      view: [head],
      watch: [fail("", "gate-exec\tfail\t1m")],
      list: [
        ok([
          { name: "gate", bucket: "pass", link: "" },
          {
            name: "gate-exec",
            bucket: "fail",
            link: "https://x.invalid/o/r/actions/runs/77/job/1",
          },
        ]),
      ],
      run: [ok("the failing step")],
    });
    const { ops, record } = opsWith();
    const error = thrown(() => waitForChecks(watchOf(), ops));
    expect(error).toBeInstanceOf(Refusal);
    expect(error).not.toBeInstanceOf(ArmedRefusal);
    expect(error.message).toBe("a check failed (log above)");
    expect(record.said.join("\n")).toContain("failed checks: gate-exec (fail)");
    expect(record.said.join("\n")).toContain("the failing step");
    const keepArmed = error instanceof ArmedRefusal;
    const plan = shipPlan({ hits: [], armed: true, refused: true, keepArmed });
    expect(plan.disarm).toBe(true);
  });

  it("the watch keeps failing until the deadline: exit with the error, auto-merge stays armed", () => {
    script({ view: [head], watch: [fail(NETWORK, PENDING_TABLE)], list: [checks("pending")] });
    // A slow network: every pause takes 5 min on the fake clock.
    const { ops, record } = opsWith({ tick: 5 * MINUTE });
    const error = thrown(() => waitForChecks(watchOf(), ops));
    expect(error).toBeInstanceOf(ArmedRefusal);
    expect(error.message).toBe(
      `could not read the checks of PR #${PR} within 15 min: gh pr checks failed without a failed check (${NETWORK})`,
    );
    expect(error.next).toBe(
      `auto-merge on PR #${PR} stays armed and the ticket In review; once GitHub answers again: node tools/ticket.mjs ship`,
    );
    expect(record.said).toHaveLength(3);
    expect(record.sleeps).toEqual([RETRY_PAUSE_MS, RETRY_PAUSE_MS, RETRY_PAUSE_MS]);
    expect(calls().some((call) => call.includes("--disable-auto"))).toBe(false);
    // `ship` (refuseAfterPr) disarms only on a refusal that does not keep auto-merge armed.
    const keepArmed = error instanceof ArmedRefusal;
    const plan = shipPlan({ hits: [], armed: true, refused: true, keepArmed });
    expect(plan).toMatchObject({ disarm: false, status: "In review" });
  });

  it("the deadline counts from the first reported check, also when the watch call failed", () => {
    const noChecks = { code: 1, err: "no checks reported on the 'agent/12-x' branch" };
    script({
      view: [head],
      watch: [noChecks, fail(NETWORK, PENDING_TABLE)],
      list: [checks("pending", "pending")],
    });
    // every pause takes 5 min: checks appear after the first, so the deadline is at 20 min, not 15
    const { ops, record } = opsWith({ tick: 5 * MINUTE });
    const error = thrown(() => waitForChecks(watchOf(), ops));
    expect(error).toBeInstanceOf(ArmedRefusal);
    expect(record.said.filter((line) => line.includes("watching again"))).toHaveLength(3);
    expect(record.clock).toBe(20 * MINUTE);
  });

  it("the human path's required-checks wait: --required on both calls, retried the same way", () => {
    script({
      view: [head],
      watch: [fail(NETWORK), ok("all required checks passed")],
      list: [checks("pending"), checks("pass")],
    });
    const { ops, record } = opsWith();
    expect(waitForChecks(watchOf({ required: true, armed: false }), ops)).toBeUndefined();
    expect(record.said).toEqual([
      `ship: gh pr checks failed without a failed check (${NETWORK}); watching again`,
    ]);
    const checkCalls = calls().filter((call) => call.startsWith("pr checks"));
    expect(checkCalls).toHaveLength(4);
    for (const call of checkCalls) expect(call).toContain("--required");
  });
});

describe("waitForChecks and waitForProtectedCheck: read failure (#190)", () => {
  it("one failed gh pr view in the head wait is read again; the wait goes on", () => {
    script({ view: [fail(BAD_GATEWAY), head], watch: [ok("passed")], list: [checks("pass")] });
    const { ops, record } = opsWith();
    expect(waitForChecks(watchOf(), ops)).toBeUndefined();
    expect(record.said).toEqual([
      `ship: gh pr view failed (${BAD_GATEWAY}); reading PR #${PR} again`,
    ]);
  });

  it("one failed gh api …/check-runs in the protected-paths wait is read again", () => {
    script({
      api: [fail(NETWORK), ok([{ id: 1, status: "completed", conclusion: "failure" }])],
    });
    const { ops, record } = opsWith();
    const conclusion = waitForProtectedCheck({ repo: REPO, sha: SHA }, ops);
    expect(conclusion).toBe("failure");
    expect(record.said).toEqual([
      `ship: gh api …/check-runs failed (${NETWORK}); reading the protected-paths check again`,
    ]);
  });

  it("a protected-paths read that keeps failing ends at 15 min and leaves the PR as it is", () => {
    script({ api: [fail(NETWORK)] });
    const { ops } = opsWith({ tick: 8 * MINUTE });
    const error = thrown(() => waitForProtectedCheck({ repo: REPO, sha: SHA }, ops));
    expect(error).toBeInstanceOf(ArmedRefusal);
    expect(error.message).toBe(
      `could not read the protected-paths check on ${SHA.slice(0, 7)} within 15 min: gh api …/check-runs failed (${NETWORK})`,
    );
    expect(error.next).toBe(
      "this ship leaves the PR as it is and the ticket In review; once GitHub answers again: node tools/ticket.mjs ship",
    );
  });
});

describe("waitForProtectedCheck: protected-paths timeout (#697)", () => {
  it("with no check run for the head, the refusal says to close and reopen the PR", () => {
    script({ api: [ok([])] });
    const { ops } = opsWith({ tick: 8 * MINUTE });
    const error = thrown(() => waitForProtectedCheck({ repo: REPO, sha: SHA }, ops));
    expect(error).toBeInstanceOf(Refusal);
    expect(error).not.toBeInstanceOf(ArmedRefusal);
    expect(error.message).toBe(
      `no check run of protected-paths exists on ${SHA.slice(0, 7)} after 15 min`,
    );
    expect(error.next).toBe(
      "a re-ship of an unchanged branch starts no workflow, so close and reopen the PR (or push a commit), then ship again",
    );
  });

  it("with a run in progress, the refusal says to inspect the Actions tab", () => {
    script({ api: [ok([{ id: 1, status: "in_progress", conclusion: null }])] });
    const { ops } = opsWith({ tick: 8 * MINUTE });
    const error = thrown(() => waitForProtectedCheck({ repo: REPO, sha: SHA }, ops));
    expect(error).toBeInstanceOf(Refusal);
    expect(error).not.toBeInstanceOf(ArmedRefusal);
    expect(error.message).toBe(
      `check protected-paths did not complete on ${SHA.slice(0, 7)} within 15 min (cancelled runs are skipped)`,
    );
    expect(error.next).toBe("inspect the Actions tab (workflow protected-paths), then ship again");
  });

  it("the last read decides: a run that appears after an empty read gets the Actions tab", () => {
    script({ api: [ok([]), ok([{ id: 1, status: "in_progress", conclusion: null }])] });
    const { ops } = opsWith({ tick: 8 * MINUTE });
    const error = thrown(() => waitForProtectedCheck({ repo: REPO, sha: SHA }, ops));
    expect(error.message).toBe(
      `check protected-paths did not complete on ${SHA.slice(0, 7)} within 15 min (cancelled runs are skipped)`,
    );
    expect(error.next).toBe("inspect the Actions tab (workflow protected-paths), then ship again");
  });

  it("with only cancelled runs, a run exists: the refusal says to inspect the Actions tab", () => {
    script({ api: [ok([{ id: 1, status: "completed", conclusion: "cancelled" }])] });
    const { ops } = opsWith({ tick: 8 * MINUTE });
    const error = thrown(() => waitForProtectedCheck({ repo: REPO, sha: SHA }, ops));
    expect(error.message).toBe(
      `check protected-paths did not complete on ${SHA.slice(0, 7)} within 15 min (cancelled runs are skipped)`,
    );
    expect(error.next).toBe("inspect the Actions tab (workflow protected-paths), then ship again");
  });
});
