// What `tools/ticket.mjs ship` decides: whether it runs the gate before the push, which files need
// a human merge, and what it does once the PR exists. Pure decisions, no IO.
import { resolve } from "node:path";
import {
  OUTSIDE_AGENT_PATHS,
  outsideAgentPaths,
  protectedFiles,
} from "../gate/checks/protected-paths.mjs";
import { EXPECTED_RULESET_FILE, RULESET_BRANCH, rulesetProblems } from "../lib/ruleset.mjs";
import { BYPASS_BUTTON, codeOwnerMerge, ownerCommand } from "./summary.mjs";

/** The check that runs base-branch code on the PR's file list (protected-paths.yml). */
export const PROTECTED_CHECK = "protected-paths";
const HOOKS_DIR = ".githooks";
/** This repo's pre-push hook, which runs the gate on a push. */
export const PRE_PUSH_HOOK = `${HOOKS_DIR}/pre-push`;

/**
 * Whether `ship` runs the gate itself before `git push`. It does not when the push runs it: git
 * uses this repo's hooks (`hooksPath` resolves to `<root>/.githooks`), the pre-push hook is
 * executable, and the push publishes commits (the hook skips the gate for an up-to-date push).
 */
export function shipRunsGate({ root, hooksPath, hookExecutable, publishes }) {
  const hooksDir = resolve(root, HOOKS_DIR);
  const hookActive = hooksPath !== "" && resolve(root, hooksPath) === hooksDir;
  return !(hookActive && hookExecutable && publishes);
}

/**
 * Files among `files` that need a human merge, by the rule of `humanMergeFiles` applied to the
 * base branch's and the working tree's policies together: a file matching the union of both
 * `protectedPaths` gets its first such pattern; otherwise a file outside the `agentPaths` of
 * either policy that has them gets `(outside agentPaths)`. A PR can add protection and narrow the
 * allowlist, but never drop protection or widen the allowlist for its own files.
 */
export function shipProtectedHits(files, basePolicy, headPolicy) {
  const protectedPaths = [...new Set([...basePolicy.protectedPaths, ...headPolicy.protectedPaths])];
  const allowlists = [basePolicy.agentPaths, headPolicy.agentPaths].filter(
    (list) => list !== undefined,
  );
  return files.flatMap((file) => {
    const hits = protectedFiles([file], { protectedPaths });
    if (hits.length > 0) return hits;
    const outside = allowlists.some((list) => outsideAgentPaths(file, list));
    return outside ? [{ file, pattern: OUTSIDE_AGENT_PATHS }] : [];
  });
}

/**
 * The conclusion of the `protected-paths` check on a head from its check runs (`{ id, status,
 * conclusion }`), or null while the deciding run has not completed. Cancelled runs are skipped: the
 * workflow's concurrency group cancels a run still pending when a newer one queues. The latest
 * other run decides.
 */
export function protectedCheckConclusion(runs) {
  const latest = runs
    .filter((run) => run.conclusion !== "cancelled")
    .reduce((a, b) => (a === null || b.id > a.id ? b : a), null);
  if (latest?.status !== "completed") return null;
  return latest.conclusion ?? "unknown";
}

/**
 * The two lines `ship` prints under `awaiting human merge` while GitHub still requires a review
 * (`reviewDecision` of the PR), or null: what the PR waits for, then `run: ` and the owner's command
 * for `target` (`{ pr, repo }`, `ownerCommand`). `codeOwner`: `policy.codeOwner`, undefined without one;
 * `opener`: the login that opened the PR, null for the shared login. The merge path is the one
 * the PR body's to-do names (`codeOwnerMerge`): the owner cannot approve a PR his own account
 * opened, so that one merges through the admin bypass; any other waits for his approval.
 */
export function humanMergeHint(reviewDecision, codeOwner, opener, target) {
  if (reviewDecision !== "REVIEW_REQUIRED") return null;
  const path = codeOwnerMerge(opener, codeOwner);
  const run = `run: ${ownerCommand(path, target)}`;
  if (path === "bypass") {
    return `waiting for: @${codeOwner} (code owner) to merge through the admin bypass ("${BYPASS_BUTTON}"): his own account opened this PR, so he cannot approve it\n${run}`;
  }
  const owner = codeOwner === undefined ? "a code owner" : `@${codeOwner}`;
  return `waiting for: an approving review by ${owner} (code owner), then "Squash and merge"\n${run}`;
}

/** The line (after `ship: `) that says what the App's ruleset precheck leaves out (#130). */
const APP_BYPASS_NOTE =
  "bypass actors not visible to the App token; checked by the owner with node tools/setup/github.mjs";

/**
 * The ruleset precheck by identity, as `shipPlan`'s `ruleset` input plus a `note` for `ship` to
 * print. `kind`: the identity `ship` acts as (`app` or `shared`); `expected`: the parsed
 * `.github/ruleset-main.json`; `read({ bypassActors })` returns the live `{ rules, bypassActors }`
 * and throws on any failure (the caller turns that into `error`). GitHub returns a ruleset's
 * `bypass_actors` only to a caller with write access to it, and the App has no Administration
 * permission by design, so under `app` they are never asked for and never compared: the rules and
 * their parameters are, and the owner checks the bypass list with `tools/setup/github.mjs`. Any
 * other identity reads them, and a live actor the file does not list is a problem.
 */
export function rulesetVerdict({ kind, expected, read }) {
  const app = kind === "app";
  const live = read({ bypassActors: !app });
  const compared = app ? { rules: live.rules, bypassActors: null } : live;
  const note = app ? APP_BYPASS_NOTE : null;
  return { problems: rulesetProblems(expected, compared), error: null, note };
}

function rulesetReason({ problems, error }) {
  const subject = `ruleset on ${RULESET_BRANCH}`;
  if (error !== null) return `${subject} could not be checked: ${error}`;
  if (problems.length === 0) return null;
  return `${subject} differs from ${EXPECTED_RULESET_FILE}: ${problems.join("; ")}`;
}

/**
 * The line a ticket by an untrusted author (`shipPlan`'s `author`: `{ number, login, trusted }`)
 * puts first among the reasons for a human merge, or null for a trusted one.
 */
function authorReason(author) {
  if (author.trusted) return null;
  const who = author.login === null ? "an unknown author" : `@${author.login}`;
  return `#${author.number} was written by ${who}, not by the code owner: a human merges`;
}

/**
 * Why a human must merge, as the lines `ship` prints under `awaiting human merge`, or null when
 * nothing known so far requires it: the ticket's author line (`authorLine`, from `authorReason`)
 * first, then the protected hits. The ruleset is consulted last and only once read, so a PR that
 * takes the human path for another reason never needs it.
 */
function humanReason({ authorLine, hits, autoMerge, protectedCheck, ruleset }) {
  const lines = [authorLine, ...hits.map((hit) => `${hit.file} ← ${hit.pattern}`)];
  const known = lines.filter((line) => line !== null);
  if (known.length > 0) return known.join("\n");
  if (!autoMerge.enabled) return "autoMerge.enabled is false in .aletha/policy.json";
  // Without an owner's override the level decides (#1216), which these tools do not evaluate.
  if (autoMerge.override === undefined) {
    return "autoMerge has no override in .aletha/policy.json, and ship evaluates no level";
  }
  if (protectedCheck !== null && protectedCheck !== "success") {
    return `check ${PROTECTED_CHECK} concluded ${protectedCheck} on the PR head`;
  }
  return ruleset === null ? null : rulesetReason(ruleset);
}

/**
 * What `ship` does once the PR exists. Inputs:
 * - `author`: the ticket's author as `{ number, login, trusted }` (`login` in REST's spelling or
 *   null, `trusted` from `trustedAuthor` over `overlapAuthors`: the code owner and the agent's
 *   identity); an untrusted one takes the human path whatever the PR touches. Required unless
 *   `refused`: no plan settles without it;
 * - `hits`: protected files from `shipProtectedHits`;
 * - `autoMerge`: `policy.autoMerge` (`enabled`, `mode`, `override`: without it a human merges);
 * - `protectedCheck`: conclusion of the `protected-paths` check on the PR head (it runs
 *   base-branch code), null while it has not completed;
 * - `ruleset`: the live ruleset of `main` against `.github/ruleset-main.json` as
 *   `{ problems, error }` (`rulesetVerdict`; `error` when it could not be read), null while unread;
 * - `armed`: auto-merge may be enabled on GitHub (this ship enabled it);
 * - `refused`: ship gives up after the ticket went In review (red check, timeout, BEHIND/DIRTY);
 * - `mergeRefused`: with `refused`, it was the `gh pr merge` call GitHub refused, so the PR stays
 *   open, ready for a merge: the ticket stays In review (#188);
 * - `keepArmed`: with `refused`, a refusal that leaves auto-merge armed (the catch-up limit, #157):
 *   nothing is disarmed and the ticket stays In review.
 * Returns `{ path, disarm, arm, wait, status, reason, author }`: `path` is `human` (a human merges
 * once the checks are green; `reason` says why), `await-check` (wait for `protected-paths`, then
 * plan again), `read-ruleset` (read the ruleset, then plan again), `merge` (merge when checks are
 * green) or `refuse`; `disarm` cancels a pending auto-merge first; `arm` enables native
 * auto-merge; `wait` is the checks ship waits for before its final line (`required`, `all`, or
 * null); `status` is the board status the ticket must hold afterwards; `author` is the first line
 * of `reason` when an untrusted author sends the PR to a human, else null.
 */
export function shipPlan({
  author,
  hits,
  autoMerge,
  protectedCheck,
  armed,
  refused = false,
  mergeRefused,
  keepArmed,
  ruleset = null,
}) {
  const plan = {
    disarm: armed,
    arm: false,
    wait: null,
    status: "In review",
    reason: null,
    author: null,
  };
  if (refused) return refusedPlan(plan, { armed, mergeRefused, keepArmed });
  if (author === undefined || author === null) {
    throw new Error("shipPlan: the ticket's author is required");
  }
  const authorLine = authorReason(author);
  const reason = humanReason({ authorLine, hits, autoMerge, protectedCheck, ruleset });
  if (reason !== null) {
    // protected-paths is red by design on protected files; the required checks must still be
    // green. The ruleset is read only when nothing else sends the PR to a human, so a ruleset
    // reason means the ruleset itself is in doubt, and with it which checks are required: wait for
    // all of them, as the merge path does.
    const wait = ruleset === null ? "required" : "all";
    return { ...plan, path: "human", disarm: true, wait, reason, author: authorLine };
  }
  if (protectedCheck === null) return { ...plan, path: "await-check" };
  if (ruleset === null) return { ...plan, path: "read-ruleset" };
  return { ...plan, path: "merge", disarm: false, arm: autoMerge.mode === "native", wait: "all" };
}

/** `shipPlan` after a refusal: what stays armed and the status the ticket goes to. */
function refusedPlan(plan, { armed, mergeRefused = false, keepArmed = false }) {
  const status = mergeRefused || keepArmed ? "In review" : "In progress";
  return { ...plan, path: "refuse", disarm: armed && !keepArmed, status };
}

/** Why `ship` or `start` cancels a pending auto-merge at each site (#264), after `<who>: `. */
export const CANCEL_REASONS = {
  reship:
    "every ship cancels it before re-checking the change, and arms it again only on a PR that may merge automatically",
  refused: "ship stopped; nothing merges until the next ship",
  start: "work resumes on it",
};

/**
 * Why the human path of a settled plan (`hits`, `plan` from `shipPlan`) cancels auto-merge. The
 * ticket author's line (`plan.author`) already says "a human merges", so it stands alone.
 */
export function humanCancelReason(hits, plan) {
  if (hits.length > 0) return "it changes protected paths, so a human merges";
  return plan.author ?? `a human merges: ${String(plan.reason).split("\n")[0]}`;
}

function isLogin(login, other) {
  return typeof other === "string" && login.toLowerCase() === other.toLowerCase();
}

/**
 * Who enabled a cancelled auto-merge (`enabledBy` as gh prints it: `{ login, is_bot }`, or null)
 * and what happens next. `codeOwner`: `policy.codeOwner`, undefined without one.
 */
function armedBy(enabledBy, codeOwner) {
  const login = enabledBy?.login;
  if (typeof login !== "string" || login === "") {
    return { who: "an unknown login", next: "enable it again after approving the new head" };
  }
  const again = `@${login} enables it again after approving the new head`;
  if (isLogin(login, codeOwner)) return { who: `the code owner @${login}`, next: again };
  if (enabledBy.is_bot === true) {
    return { who: `the App ${login}`, next: "ship arms it again once the PR may merge by itself" };
  }
  return { who: `@${login}`, next: again };
}

/**
 * The line `command` (`ship`, `start`) prints after cancelling auto-merge on PR `pr` (#264), or
 * null when nothing was pending. `outcome`: `disarmAutoMerge`'s (`{ state: "none" }`,
 * `{ state: "cancelled", enabledBy }`, or `{ state: "unknown", error }` when the request could not
 * be read); `reason`: the site's (`CANCEL_REASONS`, `humanCancelReason`). Pure.
 */
export function autoMergeCancelLine({ command, pr, outcome, reason, codeOwner }) {
  if (outcome.state === "cancelled") {
    const { who, next } = armedBy(outcome.enabledBy, codeOwner);
    return `${command}: cancelled auto-merge on PR #${pr}, enabled by ${who}: ${reason}; ${next}`;
  }
  if (outcome.state !== "unknown") return null;
  const owner = typeof codeOwner === "string" ? `@${codeOwner}` : "whoever had enabled it";
  const error = String(outcome.error).split("\n")[0];
  return `${command}: could not tell whether auto-merge was armed on PR #${pr}: ${error}; cancelled it in case it was: ${reason}; if it was, ${owner} enables it again after approving the new head`;
}

/**
 * The flags of `ship`'s one `gh pr merge` call for `autoMerge` (`policy.autoMerge`): `native` arms
 * auto-merge, `poll` merges once the checks are green. No author address under any identity: the
 * squash commit is authored by the PR's opener (#188).
 */
export function mergeCallFlags({ mode, method }) {
  const flags = [`--${method}`, "--delete-branch"];
  return mode === "native" ? ["--auto", ...flags] : flags;
}
