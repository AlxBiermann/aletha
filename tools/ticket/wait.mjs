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
