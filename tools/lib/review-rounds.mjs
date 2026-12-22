// The rounds of a review (#1257): what `review.json` says about them, and whether the next round of
// a change that gets two passes starts from nothing again or judges the change since the last one.
//
// Fresh pass: the change since the last two-pass review touches a path the base branch's policy
// lists (`review.freshPassPaths`) or is larger than it states (`review.freshPassLines`). Counted
// from the two-pass review and not from the last round, so many small rounds add up. Whatever
// keeps this from being decided (no bound, no record, a commit that does not hold what the record
// says) asks for a fresh pass too.
import { displayName } from "../gate/checks/protected-paths.mjs";
import { changeEntries, commitEntries } from "./change-key.mjs";
import { UNSUPPORTED_GLOB, firstMatch } from "./glob.mjs";
import { run } from "./sh.mjs";
import { hashEntries } from "./source-hash.mjs";

/** What a round was: one pass, an independent pass with its reconciliation, or the change since. */
const ROUND_KINDS = ["one-pass", "two-pass", "delta"];
const ROUND_KEYS = ["kind", "commit", "changedHash"];
const COMMIT = /^[0-9a-f]{40}$/;
const KEY = /^[0-9a-f]{64}$/;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function roundErrors(round, i, file) {
  const where = `${file}: rounds[${i}]`;
  if (!isObject(round)) return [`${where}: must be an object`];
  const errors = Object.keys(round)
    .filter((key) => !ROUND_KEYS.includes(key))
    .map((key) => `${where}: unknown key "${key}"`);
  if (!ROUND_KINDS.includes(round.kind)) {
    errors.push(`${where}: "kind" must be one of ${ROUND_KINDS.join(", ")}`);
  } else if (i === 0 && round.kind === "delta") {
    errors.push(`${where}: "kind" of the first round cannot be delta: nothing was reviewed before`);
  }
  if (typeof round.commit !== "string" || !COMMIT.test(round.commit)) {
    errors.push(`${where}: "commit" must be 40 lowercase hex characters`);
  }
  if (typeof round.changedHash !== "string" || !KEY.test(round.changedHash)) {
    errors.push(`${where}: "changedHash" must be 64 lowercase hex characters`);
  }
  return errors;
}

/**
 * Error strings of the optional `rounds` of a review record: oldest first, the last one the round
 * the record is about. Pure.
 */
export function roundsErrors({ rounds, changedHash }, file) {
  if (rounds === undefined) return [];
  if (!Array.isArray(rounds) || rounds.length === 0) {
    return [`${file}: "rounds" must be a list of at least one round`];
  }
  const errors = rounds.flatMap((round, i) => roundErrors(round, i, file));
  if (errors.length === 0 && rounds.at(-1).changedHash !== changedHash) {
    errors.push(`${file}: "rounds" must end with the round of the record's changedHash`);
  }
  return errors;
}

/** One line for the PR body: each round and the commit it judged; `""` without rounds. Pure. */
export function roundsLine(rounds) {
  if (rounds === undefined) return "";
  return `Rounds: ${rounds.map(({ kind, commit }) => `${kind} at ${commit.slice(0, 9)}`).join(", ")}.`;
}

/**
 * The bound of a policy, `{ paths, lines }`, or null when it states none. A malformed one throws:
 * read as none it would only cost a pass, but nobody would see the mistake.
 */
export function freshPassBound(policy) {
  const { review } = policy;
  if (review === undefined) return null;
  const { freshPassPaths: paths, freshPassLines: lines, ...rest } = isObject(review) ? review : {};
  const isGlob = (glob) => typeof glob === "string" && glob !== "" && !UNSUPPORTED_GLOB.test(glob);
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every(isGlob)) {
    throw new Error('policy: "review.freshPassPaths" must be a list of globs of *, ? and **');
  }
  if (!Number.isSafeInteger(lines) || lines < 1) {
    throw new Error('policy: "review.freshPassLines" must be a positive integer');
  }
  const [unknown] = Object.keys(rest);
  if (unknown !== undefined) throw new Error(`policy: "review.${unknown}" is unknown`);
  return { paths, lines };
}

/** Why the change `since` the last two-pass review needs a fresh pass, or null. Pure. */
export function freshPassReason(since, bound) {
  for (const file of since.files) {
    const pattern = firstMatch(file, bound.paths);
    if (pattern !== null) {
      return `the change since touches ${displayName(file)} ← ${pattern}`;
    }
  }
  if (since.lines <= bound.lines) return null;
  const size = Number.isFinite(since.lines) ? `${since.lines} lines` : "a file that is no text";
  return `the change since is larger than ${bound.lines} lines (${size})`;
}

function git(root, args) {
  const result = run("git", args, { cwd: root });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.code}): ${result.out.trim()}`);
  }
  return result.stdout;
}

/**
 * The entries of the change `round` judged, or null when its commit is not in the branch or does
 * not hold the change the record names.
 */
function judgedEntries(root, { commit, changedHash }) {
  const known = run("git", ["merge-base", "--is-ancestor", commit, "HEAD"], { cwd: root });
  if (known.code !== 0) return null;
  const entries = commitEntries(root, commit);
  return hashEntries(entries) === changedHash ? entries : null;
}

/** The paths whose entry differs between two states of the branch's own change, sorted. Pure. */
function movedFiles(before, after) {
  const old = new Map(before.map(({ path, oid }) => [path, oid]));
  const now = new Map(after.map(({ path, oid }) => [path, oid]));
  const paths = new Set([...old.keys(), ...now.keys()]);
  return [...paths].filter((path) => old.get(path) !== now.get(path)).sort();
}

/** Added and removed lines of `files` between `commit` and `HEAD`; infinite when one is no text. */
function changedLines(root, commit, files) {
  if (files.length === 0) return 0;
  const args = ["--literal-pathspecs", "diff", "--numstat", "--no-renames", "--no-textconv"];
  return git(root, [
    ...args,
    "--no-ext-diff",
    "--ignore-submodules=none",
    commit,
    "HEAD",
    "--",
    ...files,
  ])
    .split("\n")
    .filter((line) => line !== "")
    .reduce((sum, line) => {
      const [added, removed] = line.split("\t");
      return sum + (added === "-" ? Infinity : Number(added) + Number(removed));
    }, 0);
}

/**
 * What the next round of the committed branch at `state.root` is, by the record `review` (as read,
 * perhaps stale, or null) and `policy`: `{ kind: "two-pass", reason }`, `reason` null for a
 * first review, or `{ kind: "delta", commit, files, lines }`: the last round's commit, the files
 * whose own change differs since, and the lines since the two-pass review. Files of a merge of the
 * base branch count only where they changed the branch's own hunks; in such a file its lines count.
 */
export function nextRound({ root, files }, review, policy) {
  const fresh = (reason) => ({ kind: "two-pass", reason });
  if (review === null) return fresh(null);
  const bound = freshPassBound(policy);
  if (bound === null) return fresh("the base branch's policy states no bound");
  if (roundsErrors(review, "review.json").length > 0)
    return fresh("the record's rounds are invalid");
  const { rounds = [] } = review;
  const full = rounds.findLast(({ kind }) => kind === "two-pass");
  if (full === undefined) return fresh("the record names no two-pass round");
  const reviewed = judgedEntries(root, full);
  const last = rounds.at(-1) === full ? reviewed : judgedEntries(root, rounds.at(-1));
  if (reviewed === null || last === null) {
    return fresh("a round's commit is not in the branch or holds another change than recorded");
  }
  const now = changeEntries(root, { files });
  const since = movedFiles(reviewed, now);
  const lines = changedLines(root, full.commit, since);
  const reason = freshPassReason({ files: since, lines }, bound);
  if (reason !== null) return fresh(reason);
  return { kind: "delta", commit: rounds.at(-1).commit, files: movedFiles(last, now), lines };
}
