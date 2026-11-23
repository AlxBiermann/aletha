// `node tools/ticket.mjs keep-current [<PR>…]` without `--dry-run` (#326): the orchestrator
// session, acting as the App on the owner's word, keeps the PRs the code owner approved and armed
// himself up to date with `main`, one PR at a time, until each merges. Per PR it loops through
// phases (`select`, `head`, `checks`, `merge`), polling every `POLL_MS`. `select` reads the
// selection of #325 again (`qualify`) right before every update, so it acts only on a PR that
// qualifies at that moment. The only write call is `update-branch`; it never approves, arms,
// merges, cancels auto-merge, pushes, labels or comments. After each update of its own it checks
// that GitHub kept the owner's approval and arming (unmeasured for an update by the App) and stops
// the whole run when either is gone. Clock, sleeps and signals come in through `ops`, so tests
// drive it with a stub `gh`, real git in temp repos and a fake clock.
import { Refusal, gh } from "./github.mjs";
import {
  NOT_RED,
  keepCurrent,
  keepCurrentArgs,
  keepCurrentSetup,
  lazyPr,
  liveOps,
  mainRedIssue,
  openPrNumbers,
  ownerHold,
  qualify,
  readRequiredChecks,
  readView,
  withFetch,
} from "./keep-current.mjs";
import {
  CATCH_UP_LIMIT,
  CHECK_START_LIMIT_MS,
  MERGE_TIMEOUT_MS,
  RETRY_PAUSE_MS,
  UPDATE_HEAD_WAIT_MS,
  checksState,
  updateRefusal,
} from "./wait.mjs";

const MINUTE_MS = 60 * 1000;
/** How often a PR is read while the loop waits on it. */
const POLL_MS = 10_000;
/** How long the required checks of one head may take to turn green: to start, then to finish. */
export const CHECKS_LIMIT_MS = CHECK_START_LIMIT_MS + MERGE_TIMEOUT_MS;
/** How long one PR may take, from its first read; then it is left still waiting. */
export const PR_LIMIT_MS = 60 * MINUTE_MS;
/** How long one run may take; then it stops before its next read. */
export const RUN_LIMIT_MS = 180 * MINUTE_MS;
/**
 * How long after its update the loop waits before it judges whether GitHub kept the owner's
 * approval and arming: GitHub moves the approval to the new head on its own time (#211).
 */
const HOLD_SETTLE_MS = 2 * MINUTE_MS;
/** The signals that stop a run cleanly. */
const SIGNALS = ["SIGINT", "SIGTERM"];
/** Merge states that send a waiting PR back to `select`. */
const BACK = ["BEHIND", "DIRTY"];
const NOT_FOUND = /Could not resolve to a PullRequest/;
const PERMISSION =
  'the acting identity may not update branches: an App needs Pull requests and Contents: Read and write (the owner grants them, checklist on #29); until then the owner clicks "Update branch"';

/** Ends the whole run: `message` names the cause, `left` what it means for the PR in work. */
class RunStop extends Error {
  constructor(cause, left) {
    super(cause);
    this.left = left;
  }
}

const minutes = (ms) => `${ms / MINUTE_MS} min`;
const short = (sha) => String(sha).slice(0, 7);

/** A PR's end in this run: `kind` is `merged`, `skipped`, `waiting` or `left`. */
function outcome(n, kind, reason = "") {
  return { n, kind, reason };
}

const KIND_WORDS = {
  merged: "merged",
  skipped: "skipped",
  waiting: "still waiting",
  left: "left alone",
};

/** `merged`, or `<kind words>: <reason>`. Pure. */
function outcomeText({ kind, reason }) {
  return kind === "merged" ? KIND_WORDS.merged : `${KIND_WORDS[kind]}: ${reason}`;
}

/**
 * The closing lines of a run over `results` (`outcome`s, in order): the counts, then one line per
 * PR. Pure.
 */
export function summaryLines(results) {
  const count = (kind) => results.filter((result) => result.kind === kind).length;
  const counts = Object.keys(KIND_WORDS).map((kind) => `${count(kind)} ${KIND_WORDS[kind]}`);
  return [
    `keep-current: ${counts.join(", ")}`,
    ...results.map((result) => `  PR #${result.n}: ${outcomeText(result)}`),
  ];
}

/**
 * 0 when every PR that counts merged, else 1. A PR left alone at its first read counts only when
 * it was named (`left` is given only without a list). Pure.
 */
export function exitCode(results) {
  return results.every((result) => result.kind === "merged" || result.kind === "left") ? 0 : 1;
}

/**
 * What GitHub's answer to an `update-branch` call means: `{ action: "moved" }` (accepted),
 * `skip` (`reason`: someone pushed, or another refusal; this PR only) or `stop` (`cause`: a
 * missing permission fails every PR). `out`: the call's output; `pr`, `head` name them. Pure.
 */
export function updateVerdict({ code, out, pr, head }) {
  if (code === 0) return { action: "moved" };
  const { cause } = updateRefusal({ out, pr, head });
  if (/HTTP 403/.test(out)) return { action: "stop", cause: `${cause}; ${PERMISSION}` };
  if (/HTTP 422/.test(out) && /expected head sha/i.test(out)) {
    return { action: "skip", reason: `someone pushed to it: ${cause}` };
  }
  return { action: "skip", reason: cause };
}

/** The stop after the owner's `hold` (`ownerHold`) did not survive an update by `who`. */
function holdStop(r, n, hold) {
  const owner = `@${r.codeOwner}`;
  if (hold.what === "approval") {
    return new RunStop(
      `GitHub dismissed ${owner}'s approval on PR #${n} after an update by ${r.who}; keep-current stops so no other PR loses its approval: approve PR #${n} again`,
      `${hold.reason}: approve PR #${n} again`,
    );
  }
  return new RunStop(
    `GitHub cancelled the auto-merge ${owner} enabled on PR #${n} after an update by ${r.who}; keep-current stops so no other PR loses it: enable auto-merge on PR #${n} again`,
    `${hold.reason}: enable auto-merge on PR #${n} again`,
  );
}

/** The PR of `view` as `qualify` reads it (`lazyPr`), fetching origin for its trial merge. */
function prOf(r, c, view) {
  return lazyPr(r.repo, c.n, { ops: r.lazy, prefix: r.prefix, view });
}

/**
 * After an update of its own (`c.held`): whether the loop may go on. True when nothing is left to
 * judge, or when the owner's approval and arming held at the new head; false while GitHub may
 * still be moving the approval (`HOLD_SETTLE_MS`, unless `now`); throws a `RunStop` when either
 * is gone. A head this run did not make says nothing about its update, so it ends the check.
 */
function holdSettled(r, c, view, { pr = prOf(r, c, view), now = false } = {}) {
  if (!c.held) return true;
  if (view.headRefOid !== c.head) {
    c.held = false;
    return true;
  }
  if (!now && r.ops.now() - c.updatedAt < HOLD_SETTLE_MS) return false;
  const hold = ownerHold(pr, r.options);
  if (hold !== null) throw holdStop(r, c.n, hold);
  c.held = false;
  return true;
}

/**
 * Before a PR ends unmerged while its update is not judged yet (a time limit, a failed head
 * wait): waits out the rest of `HOLD_SETTLE_MS`, then judges it. A read that fails here stops the
 * run, so no further PR is updated while this one is unchecked.
 */
async function finalHold(r, c) {
  if (!c.held) return;
  const rest = c.updatedAt + HOLD_SETTLE_MS - r.ops.now();
  if (rest > 0) await r.ops.sleep(rest);
  // A signal ends the sleep early; judging now could blame GitHub for a review it is still moving.
  const signal = r.ops.stopRequested();
  if (signal !== null) {
    throw new RunStop(signal, `update not confirmed: the run stopped on ${signal}`);
  }
  try {
    holdSettled(r, c, readView(r.repo, c.n), { now: true });
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const line = error.message.split("\n")[0];
    throw new RunStop(
      `could not read PR #${c.n} to confirm that GitHub kept @${r.codeOwner}'s approval and auto-merge after the update by ${r.who} (${line}); keep-current stops so no other PR is updated unchecked`,
      `update not confirmed: check PR #${c.n}'s approval and auto-merge`,
    );
  }
}

/**
 * What `view` says about a PR that waits on head `head`: `merged`, `closed`, `select` (behind, in
 * conflict, or a new head) or null (still waiting). Pure.
 */
export function viewVerdict(view, head) {
  if (view.state === "MERGED") return "merged";
  if (view.state === "CLOSED") return "closed";
  if (BACK.includes(view.mergeStateStatus) || view.headRefOid !== head) return "select";
  return null;
}

/**
 * The required checks `list` (`{ name, bucket }`) of a head waited on for `elapsedMs`:
 * `{ action: "green" }`, `{ action: "red", name }` (the first failed one), `{ action: "wait" }`
 * (pending, cancelled, or none reported yet, within `CHECKS_LIMIT_MS`) or `{ action: "timeout" }`.
 * A cancelled run is no failure: an update supersedes the old head's runs. Pure.
 */
export function checksVerdict(list, elapsedMs) {
  const state = checksState(list.map((check) => check.bucket));
  if (state === "fail") {
    return { action: "red", name: list.find((check) => !NOT_RED.includes(check.bucket)).name };
  }
  if (state === "pass") return { action: "green" };
  return elapsedMs <= CHECKS_LIMIT_MS ? { action: "wait" } : { action: "timeout" };
}

/**
 * `viewVerdict` as a step: an `outcome` (merged, closed), null (back to `select`, `c.phase` set),
 * or undefined (still waiting).
 */
function settled(c, view) {
  const verdict = viewVerdict(view, c.head);
  if (verdict === "merged") return outcome(c.n, "merged");
  if (verdict === "closed") return outcome(c.n, "skipped", "closed without merging");
  if (verdict === null) return undefined;
  c.phase = "select";
  return null;
}

function enter(r, c, phase) {
  c.phase = phase;
  c.phaseSince = r.ops.now();
  return null;
}

/** The `update-branch` call on the PR at `head`: the only write of the command. */
function update(r, c, head) {
  const path = `repos/${r.repo}/pulls/${c.n}/update-branch`;
  let call;
  try {
    call = gh(["api", path, "-X", "PUT", "-f", `expected_head_sha=${head}`]);
  } catch (error) {
    // The App's token lacks the permission (`ghDenied`): no PR can be updated.
    if (error instanceof Refusal)
      throw new RunStop(`${error.message}; ${error.next}`, "not updated");
    throw error;
  }
  const verdict = updateVerdict({ code: call.code, out: call.out, pr: c.n, head });
  if (verdict.action === "stop") throw new RunStop(verdict.cause, "not updated");
  if (verdict.action === "skip") return outcome(c.n, "skipped", verdict.reason);
  c.updates += 1;
  c.held = true;
  c.updatedAt = r.ops.now();
  c.oldHead = head;
  return enter(r, c, "head");
}

/** Acts on `qualify`'s verdict on the PR at `view`; `first`: its first read in this run. */
function act(r, c, { view, verdict, first }) {
  if (verdict.action === "leave") {
    return outcome(c.n, first && !r.given ? "left" : "skipped", verdict.reason);
  }
  if (verdict.action === "agent") return outcome(c.n, "skipped", verdict.reason);
  c.head = view.headRefOid;
  if (verdict.action === "wait") {
    if (first)
      r.say(`PR #${c.n}: up to date at ${short(c.head)}; waiting for its checks and merge`);
    return enter(r, c, "checks");
  }
  if (c.updates >= CATCH_UP_LIMIT) {
    return outcome(c.n, "waiting", `fell behind main again after ${CATCH_UP_LIMIT} updates`);
  }
  return update(r, c, view.headRefOid);
}

/**
 * Step 1: read the selection again (`qualify`) and act on its verdict: skip, wait for checks and
 * merge, or update. Before every read a trusted `main-red` issue stops the run; while GitHub
 * computes the merge state (`UNKNOWN`, up to a minute after a merge) it waits, and after an
 * update of its own it judges the owner's approval and arming before anything else.
 */
function select(r, c) {
  const red = mainRedIssue(r.repo);
  if (red !== undefined) {
    throw new RunStop(`main is red (#${red.number}): fix main first`, "not moved on: main is red");
  }
  const view = readView(r.repo, c.n);
  if (view.state === "OPEN" && view.mergeStateStatus === "UNKNOWN") return null;
  const pr = prOf(r, c, view);
  if (!holdSettled(r, c, view, { pr })) return null;
  const verdict = qualify(pr, r.options);
  const first = c.first;
  c.first = false;
  return act(r, c, { view, verdict, first });
}

/** Step 2: waits for the head GitHub's update made. */
function head(r, c) {
  const view = readView(r.repo, c.n);
  if (view.headRefOid !== c.oldHead) {
    c.head = view.headRefOid;
    r.say(`PR #${c.n}: main moved; updated to ${short(c.head)} (${c.updates}/${CATCH_UP_LIMIT})`);
    return enter(r, c, "checks");
  }
  if (r.ops.now() - c.phaseSince <= UPDATE_HEAD_WAIT_MS) return null;
  const reason = `GitHub accepted the update but its head is still ${short(c.oldHead)} after ${minutes(UPDATE_HEAD_WAIT_MS)}`;
  return outcome(c.n, "waiting", reason);
}

/**
 * Step 3: waits until the head's required checks are green (`checksVerdict`); a failed one skips
 * the PR. Behind or in conflict meanwhile, it goes back to `select`. Green or red after an update
 * of its own, it first judges the owner's approval and arming.
 */
function checks(r, c) {
  const view = readView(r.repo, c.n);
  const end = settled(c, view);
  if (end !== undefined) return end;
  const verdict = checksVerdict(readRequiredChecks(r.repo, c.n), r.ops.now() - c.phaseSince);
  if (verdict.action === "wait") return null;
  if (verdict.action === "timeout") {
    const reason = `required checks on ${short(c.head)} not green after ${minutes(CHECKS_LIMIT_MS)}`;
    return outcome(c.n, "waiting", reason);
  }
  if (!holdSettled(r, c, view)) return null;
  if (verdict.action === "red") {
    return outcome(c.n, "skipped", `required check ${verdict.name} failed: its agent re-ships`);
  }
  r.say(`PR #${c.n}: required checks green on ${short(c.head)}; waiting for its merge`);
  return enter(r, c, "merge");
}

/**
 * Step 4: waits for the owner's armed auto-merge. Behind, in conflict, a new head, or the
 * approval or arming gone: back to `select`, which names why a PR no longer qualifies.
 */
function merge(r, c) {
  const view = readView(r.repo, c.n);
  const end = settled(c, view);
  if (end !== undefined) return end;
  if (view.reviewDecision !== "APPROVED" || view.autoMergeRequest == null) {
    c.phase = "select";
    return null;
  }
  if (r.ops.now() - c.phaseSince <= MERGE_TIMEOUT_MS) return null;
  const reason = `not merged ${minutes(MERGE_TIMEOUT_MS)} after its checks went green: open review threads or a missing check block it`;
  return outcome(c.n, "waiting", reason);
}

const PHASES = { select, head, checks, merge };

/** Stops the run on a signal or at its time limit, before any further read. */
function guardRun(r) {
  const signal = r.ops.stopRequested();
  if (signal !== null) throw new RunStop(signal, `the run stopped on ${signal}`);
  if (r.ops.now() - r.started >= RUN_LIMIT_MS) {
    const limit = `the run reached its limit of ${minutes(RUN_LIMIT_MS)}`;
    throw new RunStop(limit, limit);
  }
}

/**
 * One step of PR `c`. A read that fails is no verdict (#190): it is said and read again, except
 * for a PR GitHub does not know, which no retry brings back.
 */
function step(r, c) {
  try {
    return { result: PHASES[c.phase](r, c), pause: POLL_MS };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    if (NOT_FOUND.test(error.message)) {
      return { result: outcome(c.n, "skipped", `GitHub knows no PR #${c.n} in ${r.repo}`) };
    }
    const said = error.message
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const line = said.length > 1 ? `${said[0]} ${said.at(-1)}` : said[0];
    r.say(`PR #${c.n}: ${line}; reading again in ${RETRY_PAUSE_MS / 1000} s`);
    return { result: null, pause: RETRY_PAUSE_MS };
  }
}

/** One step of PR `c`, or its end when it reached `PR_LIMIT_MS`. */
function stepOrLimit(r, c) {
  if (r.ops.now() - c.since < PR_LIMIT_MS) return step(r, c);
  return { result: outcome(c.n, "waiting", `not merged within ${minutes(PR_LIMIT_MS)}`) };
}

/**
 * Works PR `n` until it merged or was given up; returns its `outcome`. A PR that ends unmerged
 * while its update is not judged yet is judged first (`finalHold`).
 */
async function keepOne(r, n) {
  const c = { n, updates: 0, since: r.ops.now(), first: true, held: false, phase: "select" };
  for (;;) {
    guardRun(r);
    const { result, pause } = stepOrLimit(r, c);
    if (result !== null) {
      if (result.kind !== "merged") await finalHold(r, c);
      return result;
    }
    await r.ops.sleep(pause);
  }
}

/**
 * Works the PRs of `list` one after another; a `RunStop` leaves the PR in work with its reason
 * and every later one not reached.
 */
async function keepAll(r, list) {
  const results = [];
  for (const n of list) {
    if (r.stopped) {
      results.push(outcome(n, "waiting", "not reached"));
      continue;
    }
    let started = false;
    try {
      guardRun(r);
      started = true;
      const result = await keepOne(r, n);
      r.say(`PR #${n}: ${outcomeText(result)}`);
      results.push(result);
    } catch (error) {
      if (!(error instanceof RunStop)) throw error;
      r.stopped = true;
      r.say(`stopped: ${error.message}`);
      results.push(outcome(n, "waiting", started ? error.left : "not reached"));
    }
  }
  return results;
}

/**
 * The IO of a real run: `liveOps` plus the wall clock, and sleeps (`Atomics.waitAsync`) that a
 * `SIGINT` or `SIGTERM` ends at once. While the run lasts the handlers keep Node from exiting on
 * those signals and an open message port keeps its event loop alive (a pending `waitAsync` holds
 * none); `close()` releases both.
 */
export function liveRunOps() {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  let signal = null;
  const handlers = SIGNALS.map((name) => {
    const handler = () => {
      signal ??= name;
      Atomics.notify(cell, 0);
    };
    process.on(name, handler);
    return [name, handler];
  });
  const { port1 } = new MessageChannel();
  port1.on("message", () => {});
  return {
    ...liveOps(),
    now: () => Date.now(),
    stopRequested: () => signal,
    sleep: async (ms) => {
      if (signal === null) await Atomics.waitAsync(cell, 0, 0, ms).value;
    },
    close() {
      port1.close();
      for (const [name, handler] of handlers) process.off(name, handler);
    },
  };
}

/**
 * The update loop over `numbers` (empty: every open PR, oldest first). `ops`: the dry run's
 * `{ root, git, say }` plus `now()`, `sleep(ms)` (awaited), `stopRequested()` → a signal name or
 * null, and `close()`. Prints one line per event and the summary; resolves to the exit code.
 */
export async function keepCurrentRun(numbers, ctx, ops = liveRunOps()) {
  try {
    const setup = keepCurrentSetup(ctx, ops);
    const r = {
      ...setup,
      ops,
      given: numbers.length > 0,
      started: ops.now(),
      stopped: false,
      who: setup.facts.kind === "shared" ? "the shared login" : setup.facts.login,
      say: (line) => ops.say(`keep-current: ${line}`),
      // `select` never passes an `UNKNOWN` merge state on to `lazyPr`, so its `readMergeState`
      // never pauses; its `sleep` stays synchronous like the dry run's.
      lazy: withFetch({ ...ops, sleep: () => {} }, false),
    };
    const list = r.given ? numbers : openPrNumbers(r.repo);
    r.say(
      `${list.length} PR${list.length === 1 ? "" : "s"}, one at a time: ${list.map((n) => `#${n}`).join(", ") || "none"}`,
    );
    const results = await keepAll(r, list);
    for (const line of summaryLines(results)) ops.say(line);
    return exitCode(results);
  } finally {
    ops.close?.();
  }
}

/** `keep-current [--dry-run] [<PR>…]`: the dry run (#325) or the update loop. */
export function keepCurrentCommand(args, ctx) {
  const { numbers, dryRun } = keepCurrentArgs(args);
  return dryRun ? keepCurrent(args, ctx) : keepCurrentRun(numbers, ctx);
}
