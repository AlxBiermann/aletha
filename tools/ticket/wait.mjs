// Pure decisions of `ship`'s wait loops; the loops themselves (gh calls, sleeps) are in
// `tools/ticket.mjs` (checks) and `tools/ticket/catch-up.mjs` (merge, catch-up).

const MINUTE_MS = 60 * 1000;

/**
 * How long `ship` waits for the first (required) check to appear on the pushed PR head. GitHub
 * started the workflows 85 s and about 4 min after a push on #10.
 */
export const CHECK_START_LIMIT_MS = 10 * MINUTE_MS;

/**
 * What `ship` does while it waits for the checks of the PR head to start. `elapsedMs`: time since
 * it began waiting; `seen`: `gh pr checks` reported at least one (required) check; `printed`: the
 * minute of the last progress line (0 before the first); `pr`: PR number; `required`: only
 * required checks count. Returns `{ action: "watch" }` once a check appeared, `{ action: "wait",
 * progress, printed }` before the limit (`progress`: a line to print once per started minute, else
 * null; `printed`: the value for the next call), or `{ action: "refuse", cause, next }` after it.
 */
export function checkStartDecision({ elapsedMs, seen, printed, pr, required = false }) {
  if (seen) return { action: "watch" };
  const checks = `${required ? "required " : ""}checks`;
  const limit = `${CHECK_START_LIMIT_MS / MINUTE_MS} min`;
  if (elapsedMs >= CHECK_START_LIMIT_MS) {
    return {
      action: "refuse",
      cause: `no ${checks} reported on PR #${pr} after ${limit}`,
      next: `check .github/workflows and the Actions tab of PR #${pr}; a re-ship of an unchanged branch starts no workflow, so close and reopen the PR (or push a commit), then ship again`,
    };
  }
  const minutes = Math.floor(elapsedMs / MINUTE_MS);
  if (minutes <= printed) return { action: "wait", progress: null, printed };
  const progress = `ship: no ${checks} on PR #${pr} yet after ${minutes} min; waiting up to ${limit}`;
  return { action: "wait", progress, printed: minutes };
}

/** How long `ship` waits for checks to finish and, once they are green, for the merge. */
export const MERGE_TIMEOUT_MS = 15 * MINUTE_MS;

/** The pause before `ship` repeats a read in a wait loop that failed without an answer (#190). */
export const RETRY_PAUSE_MS = 15_000;

/** The first line of a failed call's error (`run`'s result): stderr first, else its last line. */
export function errorLine({ code, stderr = "", out = "" }) {
  const lines = (text) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  return lines(stderr)[0] ?? lines(out).at(-1) ?? `exit ${String(code)}`;
}

function duration(ms) {
  return ms % MINUTE_MS === 0 ? `${ms / MINUTE_MS} min` : `${ms / 1000} s`;
}

/**
 * What `ship` does when a read in one of its wait loops failed without an answer (#190): a failed
 * call says nothing about the PR or its checks, so before `read.deadline` it is repeated after
 * `RETRY_PAUSE_MS`, printing `line`; after it `ship` refuses with `keepArmed`, leaving the PR as
 * it is. `read`: `{ what, subject, again, deadline, limitMs, pr, armed, command? }` (`what`: the
 * failed call; `subject`: what could not be read; `again`: what happens next; `armed`: this `ship`
 * armed auto-merge on PR `pr`; `command`: the command the retry line starts with, `ship` by
 * default); `error`: the call's `errorLine`; `now`: the clock. Returns
 * `{ action: "retry", line }` or `{ action: "refuse", cause, next, keepArmed: true }`.
 */
export function readFailureDecision({ read, error, now }) {
  if (now < read.deadline) {
    const line = `${read.command ?? "ship"}: ${read.what} (${error}); ${read.again}`;
    return { action: "retry", line };
  }
  const stays = read.armed
    ? `auto-merge on PR #${String(read.pr)} stays armed and the ticket In review`
    : "this ship leaves the PR as it is and the ticket In review";
  return {
    ...refuse(
      `could not read ${read.subject} within ${duration(read.limitMs)}: ${read.what} (${error})`,
      `${stays}; once GitHub answers again: ${SHIP}`,
    ),
    keepArmed: true,
  };
}

/** Buckets of `gh pr checks --json bucket` that count as green. */
export const CHECKS_GREEN = ["pass", "skipping"];

/** A cancelled check may be superseded by a newer run (`cancel-in-progress`); wait this long. */
const CANCELLED_GRACE_MS = 2 * MINUTE_MS;

/**
 * One state for a set of check buckets (`gh pr checks --json bucket`): `fail` when one failed or
 * is unknown, else `cancel` when one was cancelled, else `pending` when one is pending or none
 * is reported, else `pass` (every bucket `pass` or `skipping`).
 */
export function checksState(buckets) {
  const known = [...CHECKS_GREEN, "pending", "cancel"];
  if (buckets.some((b) => !known.includes(b))) return "fail";
  if (buckets.includes("cancel")) return "cancel";
  if (buckets.length === 0 || buckets.includes("pending")) return "pending";
  return "pass";
}

/**
 * What ship does when `gh pr checks --watch` ended with exit 0 (it also ends on cancelled checks):
 * `green` (every check passed), `wait` (still pending, or cancelled for less than the grace period a
 * superseding run needs to appear), or `red`. `sinceStart`/`sinceCancel`: ms since the first check
 * was reported and since a cancelled check was first seen.
 */
export function watchVerdict(state, { sinceStart, sinceCancel }) {
  if (state === "pass") return "green";
  if (state === "cancel") return sinceCancel < CANCELLED_GRACE_MS ? "wait" : "red";
  if (state === "pending") return sinceStart < MERGE_TIMEOUT_MS ? "wait" : "red";
  return "red";
}

/**
 * After a `gh pr checks --watch` call that did not report "no checks": `code` is its exit code,
 * `listed` the check list read right after it (`{ buckets }`, or `{ error }` when that call failed
 * too). Only the list says a check failed (#190): `red` when it shows one; `unread` when the list
 * could not be read or the watch failed without a failed check (read again within the deadline);
 * `judge` when the watch ended (exit 0) and the list has no failure (`watchVerdict` decides).
 */
export function watchCallDecision({ code, listed }) {
  if (listed.error !== undefined) return "unread";
  if (checksState(listed.buckets) === "fail") return "red";
  return code === 0 ? "judge" : "unread";
}

/**
 * How long an armed PR may show `reviewDecision: REVIEW_REQUIRED` after its checks went green. The
 * `protected-paths` run approves a PR that needs no human before its check completes, and `ship`
 * waits for that check before it arms, so a missing approval after this is no race.
 */
const REVIEW_GRACE_MS = 2 * MINUTE_MS;

function refuse(cause, next) {
  return { action: "refuse", cause, next };
}

/** Updates of a behind PR one `ship` makes on GitHub's side before it gives up (#157). */
export const CATCH_UP_LIMIT = 3;

/** How long `ship` waits for GitHub to show the head its update-branch call made. */
export const UPDATE_HEAD_WAIT_MS = 2 * MINUTE_MS;

const SHIP = "node tools/ticket.mjs ship";

/**
 * The decision on a PR that `main` left behind (`BEHIND`) or in conflict (`DIRTY`), else null.
 * With `catchUp` (native auto-merge armed by this `ship`) a behind PR is updated while fewer than
 * `CATCH_UP_LIMIT` updates were made; at the limit the refusal keeps auto-merge armed
 * (`keepArmed`): every check is required and the strict ruleset merges it only once a later push
 * made it up to date, so it may merge without a session watching.
 */
function staleDecision({ view, pr, updates, catchUp }) {
  const status = view.mergeStateStatus;
  if (status === "BEHIND" && catchUp) {
    if (updates < CATCH_UP_LIMIT) return { action: "update" };
    return {
      ...refuse(
        `PR #${pr} fell behind main again after ${CATCH_UP_LIMIT} updates by this ship`,
        `auto-merge stays armed and the ticket In review: PR #${pr} merges by itself once it is up to date and its checks are green (the owner may click "Update branch" on it); to watch it again once the other merges landed: ${SHIP}`,
      ),
      keepArmed: true,
    };
  }
  if (status !== "BEHIND" && status !== "DIRTY") return null;
  return refuse(
    "main moved: run `node tools/ticket.mjs ship` again",
    `PR #${pr} merge state is ${status}; ship merges origin/main and pushes again`,
  );
}

/**
 * The decision on an open PR whose exact tree main already holds: wait, and after the deadline
 * refuse without touching the PR (`keepArmed`). Another ship would merge main, record new proofs and
 * publish them as a change of their own, so the operator looks at GitHub first.
 */
function landedDecision({ elapsedMs, pr }) {
  if (elapsedMs <= MERGE_TIMEOUT_MS) return { action: "wait" };
  return {
    ...refuse(
      `main already holds the exact tree of PR #${pr}, but GitHub still shows it open after ${MERGE_TIMEOUT_MS / MINUTE_MS} min`,
      `do not ship again yet: check PR #${pr} and the newest commits of main on GitHub first; when main has its squash commit, the change landed and only GitHub's record of the merge is missing. Auto-merge stays armed and the ticket In review`,
    ),
    keepArmed: true,
  };
}

/**
 * What `ship` does while it waits for an armed PR to merge. `view`: `gh pr view --json
 * state,mergeStateStatus,reviewDecision`; `elapsedMs`: time since the checks of the current head
 * went green; `pr`, `repo` name it in messages; `updates`: catch-ups this `ship` made; `catchUp`:
 * a behind PR may be updated on GitHub's side (`staleDecision`). Returns `{ action: "merged" }`,
 * `{ action: "wait" }`, `{ action: "update" }` or `{ action: "refuse", cause, next, keepArmed? }`.
 * A review still required after `REVIEW_GRACE_MS` means the approval that native auto-merge waits
 * for will not come: the `protected-paths` run did not give it, or GitHub does not count it.
 * `landed`: main already holds the exact tree of the watched head (#1119), which says that GitHub
 * lags behind its own merge: only `MERGED` ends the wait well, and nothing else but the deadline
 * ends it (`landedDecision`).
 */
export function mergeWaitDecision(input) {
  const { view, elapsedMs, pr, repo, updates = 0, catchUp = false, landed } = input;
  if (view.state === "MERGED") return { action: "merged" };
  if (view.state === "CLOSED") {
    return refuse(`PR #${pr} was closed without merging`, "reopen it, then ship again");
  }
  if (landed) return landedDecision({ elapsedMs, pr });
  if (elapsedMs > MERGE_TIMEOUT_MS) {
    // Before a catch-up too: a PR that GitHub keeps reporting behind while main is already in
    // its head (`catchUpDecision` waits) ends here.
    return refuse(
      `PR #${pr} is not merged after ${MERGE_TIMEOUT_MS / MINUTE_MS} min`,
      `inspect gh pr view ${pr} -R ${repo} (open review threads block the merge), then ship again`,
    );
  }
  const stale = staleDecision({ view, pr, updates, catchUp });
  if (stale !== null) return stale;
  if (view.reviewDecision === "REVIEW_REQUIRED" && elapsedMs >= REVIEW_GRACE_MS) {
    return refuse(
      `PR #${pr} still needs an approving review ${REVIEW_GRACE_MS / MINUTE_MS} min after its checks went green`,
      `read the summary of the protected-paths run on PR #${pr}: "Approval not submitted" with Actions not permitted to approve means can_approve_pull_request_reviews in .github/repo-settings.json is not applied (the owner runs node tools/setup/github.mjs --apply, then re-runs that run); an approval by github-actions[bot] that GitHub does not count means the rollback in docs/architecture/code-owner-enforcement.md ("Transition"); then ship again`,
    );
  }
  return { action: "wait" };
}

/** The paths in both lists, sorted and once each. */
export function overlapOf(a, b) {
  const other = new Set(b);
  return [...new Set(a)].filter((path) => other.has(path)).sort();
}

/** Up to `max` paths for a message, then `and <n> more`. */
export function fileList(paths, max = 5) {
  const shown = paths.slice(0, max).join(", ");
  return paths.length > max ? `${shown} and ${paths.length - max} more` : shown;
}

/**
 * How `ship` catches up a behind PR, decided locally after `git fetch origin`. `upToDate`:
 * origin/main is already in `HEAD` (GitHub lags behind its own merge); `branchFiles`: the files
 * the branch changes (`branchFiles` of `tools/lib/source-hash.mjs`); `mainFiles`: the files
 * origin/main changed since the merge base; `keyKept`: a trial merge of origin/main is clean and
 * keeps the change key that every record holds (`mergeKeepsKey` of `tools/lib/change-key.mjs`).
 * Returns `{ action: "wait" }`, `{ action: "update", overlap }` (main changed none of the branch's
 * files, or only lines away from its hunks: update on GitHub's side, proofs and review stay current;
 * `overlap` names the files both changed) or `{ action: "merge-here", overlap }`. Pure.
 */
export function catchUpDecision({ upToDate, branchFiles, mainFiles, keyKept = false }) {
  if (upToDate) return { action: "wait" };
  const overlap = overlapOf(branchFiles, mainFiles);
  if (overlap.length > 0 && !keyKept) return { action: "merge-here", overlap };
  return { action: "update", overlap };
}

const STALE_NEXT = `${SHIP} re-runs the proofs; when gate:review is red, do a re-review round first (review-pr skill: send the reviewer the diff since the reviewed commit and name the hunks that came from main)`;

/**
 * After GitHub updated the PR to `sha`: `checks` is the local `gate --only evidence,proof-rules,review` on it
 * (`{ green, failed }`), which alone decides: proofs and review current on the new head. `overlap`
 * names the files of the branch that the update changed, for the message. Returns
 * `{ action: "wait" }` or a refusal: the merge on the PR made proofs or review red (main moved
 * again next to the branch's hunks between the fetch and GitHub's merge, GitHub's merge differs
 * from the trial merge, or main changed the tools that judge them).
 */
export function recheckDecision({ checks, overlap, pr, sha }) {
  if (checks.green) return { action: "wait" };
  const at = `PR #${pr} at ${sha.slice(0, 7)}`;
  const red = `${checks.failed.join(", ")} red`;
  const cause =
    overlap.length > 0
      ? `main changed files this branch changes while GitHub updated ${at} (${fileList(overlap)}; ${red})`
      : `the merge of main that GitHub made on ${at} left ${red}`;
  return refuse(`${cause}; auto-merge is cancelled`, STALE_NEXT);
}

/**
 * The refusal after `ship` merged origin/main locally because main changed `overlap`, re-ran the
 * proofs and ran `gate --only evidence,proof-rules,review` (`checks`); nothing was pushed.
 */
export function mergedHereRefusal({ overlap, checks, pr }) {
  const files = fileList(overlap);
  const cause = `main changed files this branch changes while PR #${pr} waited (${files}); merged origin/main here (not pushed) and re-ran the proofs; auto-merge is cancelled`;
  if (checks.failed.includes("review")) {
    return refuse(
      cause,
      `the review record is stale: do a re-review round (review-pr skill: send the reviewer the diff since the reviewed commit and name the hunks from main in ${files}), then ${SHIP}`,
    );
  }
  if (!checks.green) {
    return refuse(cause, `fix ${checks.failed.join(", ")} (pnpm gate names the fix), then ${SHIP}`);
  }
  return refuse(cause, `${SHIP} pushes the merge`);
}

/** gh's error line (`gh: … (HTTP 422)`) in `out`, else its last line. */
function ghErrorLine(out) {
  const lines = out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.find((line) => line.startsWith("gh: ")) ?? lines.at(-1) ?? "no output";
}

/** The refusal for a failed update-branch call on PR `pr` with `expected_head_sha` `head`. */
export function updateRefusal({ out, pr, head }) {
  const line = ghErrorLine(out);
  const status = /HTTP (\d{3})/.exec(line)?.[1] ?? null;
  if (status === "422" && /expected head sha/i.test(line)) {
    return refuse(
      `GitHub refused to update PR #${pr}: its head is no longer ${head.slice(0, 7)} (${line})`,
      `someone pushed to the branch: fetch it and look at the new commits, then ${SHIP}`,
    );
  }
  if (status === "403") {
    return refuse(
      `GitHub refused to update PR #${pr} (${line})`,
      `the acting identity may not update the branch: an App needs Pull requests and Contents: Read and write (the owner grants them, checklist on #29); until then a re-ship fails the same way when main moves, so the owner clicks "Update branch" on PR #${pr}, then ${SHIP}`,
    );
  }
  return refuse(
    `GitHub refused to update PR #${pr} (${line})`,
    `${SHIP} merges origin/main here and names any conflict`,
  );
}

/** The refusal when GitHub accepted the update of PR `pr` but its head stayed `head`. */
export function updateHeadRefusal({ pr, repo, head }) {
  return refuse(
    `GitHub accepted the update of PR #${pr} but its head is still ${head.slice(0, 7)} after ${UPDATE_HEAD_WAIT_MS / MINUTE_MS} min`,
    `inspect gh pr view ${pr} -R ${repo} (a conflict GitHub finds after accepting shows as DIRTY), then ${SHIP}`,
  );
}
