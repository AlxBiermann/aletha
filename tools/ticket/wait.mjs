// Pure decisions of `ship`'s wait loops; the loops themselves (gh calls, sleeps) are in
// `tools/ticket.mjs`.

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

/**
 * How long an armed PR may show `reviewDecision: REVIEW_REQUIRED` after its checks went green. The
 * `protected-paths` run approves a PR that needs no human before its check completes, and `ship`
 * waits for that check before it arms, so a missing approval after this is no race.
 */
export const REVIEW_GRACE_MS = 2 * MINUTE_MS;

function refuse(cause, next) {
  return { action: "refuse", cause, next };
}

/**
 * What `ship` does while it waits for an armed PR to merge. `view`: `gh pr view --json
 * state,mergeStateStatus,reviewDecision`; `elapsedMs`: time since its checks went green; `pr`,
 * `repo` name it in messages. Returns `{ action: "merged" }`, `{ action: "wait" }` or
 * `{ action: "refuse", cause, next }`. A review still required after `REVIEW_GRACE_MS` means the
 * approval that native auto-merge waits for will not come: the `protected-paths` run did not give
 * it, or GitHub does not count it.
 */
export function mergeWaitDecision({ view, elapsedMs, pr, repo }) {
  if (view.state === "MERGED") return { action: "merged" };
  if (view.state === "CLOSED") {
    return refuse(`PR #${pr} was closed without merging`, "reopen it, then ship again");
  }
  if (view.mergeStateStatus === "BEHIND" || view.mergeStateStatus === "DIRTY") {
    return refuse(
      "main moved: run `node tools/ticket.mjs ship` again",
      `PR #${pr} merge state is ${view.mergeStateStatus}; ship merges origin/main and pushes again`,
    );
  }
  if (view.reviewDecision === "REVIEW_REQUIRED" && elapsedMs >= REVIEW_GRACE_MS) {
    return refuse(
      `PR #${pr} still needs an approving review ${REVIEW_GRACE_MS / MINUTE_MS} min after its checks went green`,
      `read the summary of the protected-paths run on PR #${pr}: "Approval not submitted" with Actions not permitted to approve means can_approve_pull_request_reviews in .github/repo-settings.json is not applied (the owner runs node tools/setup/github.mjs --apply, then re-runs that run); an approval by github-actions[bot] that GitHub does not count means the rollback in docs/architecture.md ("Code-owner enforcement"); then ship again`,
    );
  }
  if (elapsedMs > MERGE_TIMEOUT_MS) {
    return refuse(
      `PR #${pr} is not merged after ${MERGE_TIMEOUT_MS / MINUTE_MS} min`,
      `inspect gh pr view ${pr} -R ${repo} (open review threads block the merge), then ship again`,
    );
  }
  return { action: "wait" };
}
