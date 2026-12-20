// `ship`'s waits on checks: the PR head, the `protected-paths` check before the plan settles, and
// the (required) checks of a head. The decisions are pure (`tools/ticket/wait.mjs`,
// `tools/ticket/plan.mjs`); the clock, the sleeps and the output come in through `ops`
// (`{ sleep(ms), now(), say(line) }`), so tests drive these with a stub `gh` and a fake clock.
// A read that fails without an answer is no failed check (#190): it is repeated within the wait's
// deadline (`readFailureDecision`), and at the deadline `ship` stops with the PR left as it is.
// The reads go through `ghRead`, so a token refresh without an answer is such a failed read (#220).
import { ArmedRefusal, Refusal, gh, ghRead, parseGhJson, tail } from "./github.mjs";
import { PROTECTED_CHECK, protectedCheckConclusion } from "./plan.mjs";
import {
  CHECKS_GREEN,
  MERGE_TIMEOUT_MS,
  RETRY_PAUSE_MS,
  checkStartDecision,
  checksState,
  errorLine,
  readFailureDecision,
  watchCallDecision,
  watchVerdict,
} from "./wait.mjs";

/** How long ship waits for GitHub to report the pushed commit as the PR head. */
const HEAD_WAIT_MS = 60 * 1000;
/** Poll interval while no (required) check has started on the PR head. */
const CHECK_START_POLL_MS = 10_000;
const FAILED_LOG_LINES = 80;
const NO_CHECKS = /no (required )?checks reported/i;

/**
 * A failed read (`read`, see `readFailureDecision`) with the error line `error`: prints the line
 * and pauses before the deadline; at it, throws an `ArmedRefusal`.
 */
function unread(read, error, ops) {
  const decision = readFailureDecision({ read, error, now: ops.now() });
  if (decision.action === "refuse") throw new ArmedRefusal(decision.cause, decision.next);
  ops.say(decision.line);
  ops.sleep(RETRY_PAUSE_MS);
}

/** `gh <args>` as JSON; a failed call is read again within `read.deadline` (`unread`). */
export function readJson(args, read, ops) {
  for (;;) {
    const result = ghRead(args);
    if (result.code === 0) return parseGhJson(args, result.stdout);
    unread(read, errorLine(result), ops);
  }
}

/**
 * The `read` of a `gh pr view` poll on PR `pr` (`readFailureDecision`): `armed` says whether this
 * `ship` armed auto-merge on it; `deadline` and `limitMs` are the wait's own.
 */
export function viewRead({ pr, armed, subject = `PR #${pr}`, deadline, limitMs }) {
  const again = `reading PR #${pr} again`;
  return { what: "gh pr view failed", subject, again, deadline, limitMs, pr, armed };
}

/** Waits until GitHub reports `sha` as the PR head, so checks of an older push are never read. */
function waitForHead({ repo, pr, sha, armed }, ops) {
  const limitMs = HEAD_WAIT_MS;
  const deadline = ops.now() + limitMs;
  const read = viewRead({ pr, armed, subject: `the head of PR #${pr}`, deadline, limitMs });
  for (;;) {
    const args = ["pr", "view", String(pr), "-R", repo, "--json", "headRefOid"];
    const view = readJson(args, read, ops);
    if (view.headRefOid === sha) return;
    if (ops.now() > deadline) {
      throw new Refusal(
        `PR #${pr} head is ${String(view.headRefOid).slice(0, 7)}, not the pushed ${sha.slice(0, 7)}, after ${HEAD_WAIT_MS / 1000} s`,
        `inspect gh pr view ${pr} -R ${repo}, then ship again`,
      );
    }
    ops.sleep(5000);
  }
}

/**
 * The checks of PR `pr` (required ones with `required`) as `{ checks, buckets }`, or `{ error }`
 * (the error line) when the call failed or printed no JSON. "No checks reported" is an empty list.
 */
function listChecks({ repo, pr, required }) {
  const args = ["pr", "checks", String(pr), "-R", repo, "--json", "name,bucket,link"];
  const result = ghRead(required ? [...args, "--required"] : args);
  if (result.code !== 0 && NO_CHECKS.test(result.out)) return { checks: [], buckets: [] };
  if (result.code !== 0) return { error: errorLine(result) };
  const checks = parsedChecks(result.stdout);
  if (checks === null) return { error: `output that is not JSON: ${tail(result.stdout, 1)}` };
  return { checks, buckets: checks.map((check) => check.bucket) };
}

/**
 * The check list `stdout` holds, or null when it is no JSON (a `SyntaxError`), not a list, or a
 * list holding null: none tells which checks ran. Any other failure is a bug and passes.
 */
function parsedChecks(stdout) {
  let checks;
  try {
    checks = JSON.parse(stdout);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  return Array.isArray(checks) && !checks.includes(null) ? checks : null;
}

/** Names and logs of the `checks` that are neither green nor pending. */
function failedCheckLogs(repo, checks) {
  const failed = checks.filter((c) => c.bucket !== "pending" && !CHECKS_GREEN.includes(c.bucket));
  const links = failed.map((c) => /\/actions\/runs\/(\d+)/.exec(c.link ?? "")?.[1]);
  const runIds = [...new Set(links.filter(Boolean))];
  const parts = [
    `failed checks: ${failed.map((c) => `${c.name} (${c.bucket})`).join(", ") || "(none listed)"}`,
  ];
  for (const runId of runIds) {
    const log = gh(["run", "view", runId, "-R", repo, "--log-failed"]);
    parts.push(
      `--- run ${runId} (last ${FAILED_LOG_LINES} lines) ---`,
      tail(log.out, FAILED_LOG_LINES),
    );
  }
  return parts.join("\n");
}

/** Prints the watch output and the failed checks' logs; returns the refusal (it disarms). */
function redRefusal(c, { out, checks, cause, next }, ops) {
  ops.say(tail(out, 20));
  ops.say(failedCheckLogs(c.repo, checks));
  return new Refusal(cause, next);
}

/** While no check is reported: waits with a progress line per minute, or refuses at the limit. */
function awaitFirstCheck(c, clock, ops) {
  const { pr, required } = c;
  const elapsedMs = ops.now() - clock.started;
  const start = checkStartDecision({
    elapsedMs,
    seen: false,
    printed: clock.printed,
    pr,
    required,
  });
  if (start.action === "refuse") throw new Refusal(start.cause, start.next);
  if (start.progress !== null) ops.say(start.progress);
  clock.printed = start.printed;
  ops.sleep(CHECK_START_POLL_MS);
}

/**
 * The `read` of the checks wait: 15 min from the first reported check, or from the start of the
 * wait before one appeared.
 */
function checksRead(c, clock) {
  return {
    what: "gh pr checks failed without a failed check",
    subject: `the ${requiredWord(c)}checks of PR #${c.pr}`,
    again: "watching again",
    deadline: (clock.watchStarted ?? clock.started) + MERGE_TIMEOUT_MS,
    limitMs: MERGE_TIMEOUT_MS,
    pr: c.pr,
    armed: c.armed,
  };
}

/** Judges a list without failure after a watch that ended: true when green, false after a pause. */
function judged(c, clock, { out, listed }, ops) {
  const state = checksState(listed.buckets);
  clock.cancelledSince = state === "cancel" ? (clock.cancelledSince ?? ops.now()) : null;
  const verdict = watchVerdict(state, {
    sinceStart: ops.now() - clock.watchStarted,
    sinceCancel: clock.cancelledSince === null ? 0 : ops.now() - clock.cancelledSince,
  });
  if (verdict === "green") return true;
  if (verdict === "wait") {
    ops.sleep(10_000);
    return false;
  }
  throw redRefusal(
    c,
    {
      out,
      checks: listed.checks,
      cause: `the ${requiredWord(c)}checks ended ${state}, not green (log above)`,
      next: "re-run or fix the named checks on this branch, commit if needed, then ship again",
    },
    ops,
  );
}

/** One `gh pr checks --watch` on PR `c.pr`; each refresh is a GraphQL request, so every 20 s. */
function watchOnce({ repo, pr, required }) {
  const watch = ["--watch", "--fail-fast", "--interval", "20", ...(required ? ["--required"] : [])];
  const args = ["pr", "checks", String(pr), "-R", repo, ...watch];
  return ghRead(args, { timeout: MERGE_TIMEOUT_MS });
}

/** `required ` on the human path's wait, which watches only the required checks; else empty. */
function requiredWord({ required }) {
  return required ? "required " : "";
}

/** Checks were reported: the watch ended, or the list shows some although the watch failed. */
function checksReported(result, listed) {
  return result.code === 0 || (listed.buckets ?? []).length > 0;
}

/**
 * One watch call and what follows it (`waitForChecks`); true once the checks are green. After the
 * call the check list decides (`watchCallDecision`): a failed check refuses (and `ship` disarms); a
 * failed call without one is watched again (`unread`).
 */
function watchStep(c, clock, ops) {
  const called = ops.now();
  const result = watchOnce(c);
  if (result.code !== 0 && NO_CHECKS.test(result.out)) {
    awaitFirstCheck(c, clock, ops);
    return false;
  }
  if (result.code === 124) {
    throw new Refusal(
      "checks did not finish within 15 min",
      `inspect gh pr checks ${c.pr} -R ${c.repo}, then ship again`,
    );
  }
  const listed = listChecks(c);
  const decision = watchCallDecision({ code: result.code, listed });
  if (checksReported(result, listed)) clock.watchStarted ??= called;
  if (decision === "unread") {
    unread(checksRead(c, clock), listed.error ?? errorLine(result), ops);
    return false;
  }
  if (decision === "red") {
    const cause = `a ${requiredWord(c)}check failed (log above)`;
    const next = "fix the cause on this branch, commit, then ship again";
    throw redRefusal(c, { out: result.out, checks: listed.checks, cause, next }, ops);
  }
  return judged(c, clock, { out: result.out, listed }, ops);
}

/**
 * Waits for the checks on the PR head `c.sha` (only the required ones with `c.required`) and
 * returns once all are green. `c`: `{ repo, pr, sha, required, armed }`. GitHub may start the
 * workflows minutes after a push: while no check is reported, `checkStartDecision` decides to wait
 * or refuse. `gh pr checks --watch` also ends on cancelled checks, so its exit 0 is confirmed
 * against the buckets and a cancelled check gets a grace period for a superseding run.
 */
export function waitForChecks(c, ops) {
  waitForHead(c, ops);
  const clock = { started: ops.now(), watchStarted: null, cancelledSince: null, printed: 0 };
  while (!watchStep(c, clock, ops));
}

/**
 * The refusal at the end of the protected-paths wait; `runs`: the check runs last read on `sha`.
 * Without any check run GitHub most likely dropped the PR's events: a re-ship of the unchanged
 * branch starts no workflow either, so the next step reopens the PR (#697), as
 * `checkStartDecision` says.
 */
function protectedTimeout(sha, runs) {
  const short = sha.slice(0, 7);
  if (runs.length === 0) {
    return new Refusal(
      `no check run of ${PROTECTED_CHECK} exists on ${short} after 15 min`,
      "a re-ship of an unchanged branch starts no workflow, so close and reopen the PR (or push a commit), then ship again",
    );
  }
  return new Refusal(
    `check ${PROTECTED_CHECK} did not complete on ${short} within 15 min (cancelled runs are skipped)`,
    `inspect the Actions tab (workflow ${PROTECTED_CHECK}), then ship again`,
  );
}

/**
 * Conclusion of the `protected-paths` check on `sha` (`protectedCheckConclusion`), once known.
 * It runs before the plan settles, so nothing is armed yet.
 */
export function waitForProtectedCheck({ repo, sha }, ops) {
  const deadline = ops.now() + MERGE_TIMEOUT_MS;
  const runsPath = `repos/${repo}/commits/${sha}/check-runs?check_name=${PROTECTED_CHECK}`;
  const jq = "[.check_runs[] | {id, status, conclusion}]";
  const read = {
    what: "gh api …/check-runs failed",
    subject: `the ${PROTECTED_CHECK} check on ${sha.slice(0, 7)}`,
    again: `reading the ${PROTECTED_CHECK} check again`,
    deadline,
    limitMs: MERGE_TIMEOUT_MS,
    pr: null,
    armed: false,
  };
  for (;;) {
    const runs = readJson(["api", runsPath, "--jq", jq], read, ops);
    const conclusion = protectedCheckConclusion(runs);
    if (conclusion !== null) return conclusion;
    if (ops.now() > deadline) throw protectedTimeout(sha, runs);
    ops.sleep(10_000);
  }
}
