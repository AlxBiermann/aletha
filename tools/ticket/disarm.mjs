// Cancelling a pending auto-merge (#42) and saying so (#264). The request is read first, so a PR
// without one gets no `--disable-auto` call and no line; a read that fails is repeated as every
// read of #190 is (`readJson`), and one still unread never fails `ship` or `start`: the cancel then
// runs blind, as before #264. The clock, the sleeps and the output come in through `ops`
// (`{ sleep(ms), now(), say(line) }`), so tests drive this with a stub `gh` and a fake clock.
import { readJson, viewRead } from "./checks.mjs";
import { Refusal, gh, ghJson, tail } from "./github.mjs";
import { autoMergeCancelLine } from "./plan.mjs";

/** How long the auto-merge request is read again before the cancel runs blind. */
export const DISARM_READ_MS = 30_000;

/** The `read` of `readJson` for the auto-merge request of PR `pr` (`readFailureDecision`). */
function requestRead({ command, pr }, ops) {
  const subject = `the auto-merge request of PR #${pr}`;
  const deadline = ops.now() + DISARM_READ_MS;
  return { ...viewRead({ pr, armed: false, subject, deadline, limitMs: DISARM_READ_MS }), command };
}

/**
 * `autoMergeRequest` of PR `c.pr` as `{ request }` (null: none), or `{ error }` once unread or when
 * gh printed no such field (an object, or null).
 */
function readRequest(c, ops) {
  const args = ["pr", "view", String(c.pr), "-R", c.repo, "--json", "autoMergeRequest"];
  let view;
  try {
    view = readJson(args, requestRead(c, ops), ops);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { error: error.message };
  }
  const request = view?.autoMergeRequest;
  if (request === null || typeof request === "object") return { request };
  return { error: `gh ${args.join(" ")} printed no autoMergeRequest` };
}

/**
 * The `--disable-auto` call. gh fails when none is enabled, so a failure is accepted only when the
 * PR shows no request afterwards; returns whether one was still there to cancel.
 */
function disableAuto({ repo, pr }) {
  const result = gh(["pr", "merge", String(pr), "-R", repo, "--disable-auto"]);
  if (result.code === 0) return true;
  const view = ghJson(["pr", "view", String(pr), "-R", repo, "--json", "autoMergeRequest"]);
  if (view.autoMergeRequest === null) return false;
  throw new Refusal(
    `could not disable auto-merge on PR #${pr}:\n${tail(result.out, 20)}`,
    `disable auto-merge in the merge box of PR #${pr} on GitHub, then ship again`,
  );
}

/**
 * Cancels a pending auto-merge request on PR `c.pr` of `c.repo`; `c.command` (`ship` by default)
 * starts the retry lines. Returns `{ state: "none" }` (nothing pending; no cancel call when the
 * read said so), `{ state: "cancelled", enabledBy }` (gh's `autoMergeRequest.enabledBy`), or
 * `{ state: "unknown", error }` (the request could not be read and the blind cancel went through).
 */
export function disarmAutoMerge(c, ops) {
  const read = readRequest(c, ops);
  if (read.error !== undefined) {
    return disableAuto(c) ? { state: "unknown", error: read.error } : { state: "none" };
  }
  if (read.request === null || !disableAuto(c)) return { state: "none" };
  return { state: "cancelled", enabledBy: read.request.enabledBy ?? null };
}

/**
 * `disarmAutoMerge` at a site of `ship` or `start` that says so: prints `autoMergeCancelLine` when
 * something was (or may have been) cancelled. `c`: `{ command, repo, pr, reason, codeOwner }`.
 */
export function cancelAutoMerge(c, ops) {
  const outcome = disarmAutoMerge(c, ops);
  const line = autoMergeCancelLine({ ...c, outcome });
  if (line !== null) ops.say(line);
  return outcome;
}
