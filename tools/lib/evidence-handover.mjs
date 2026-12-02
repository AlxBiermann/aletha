// What `tools/evidence.mjs` checks after it handed `run`, `rerun` or `summary` to the vendored
// product (#402): the bundle's output and exit code pass through, and the record it leaves is read
// back with Stage 0's reader. A missing bundle, or an outcome the record does not hold, fails
// closed with the command that restores the bundle; the product's own refusal passes as it is.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { changeKey } from "./change-key.mjs";
import { bundlePath, runFailure } from "./evidence-bundle.mjs";
import {
  EvidenceFailure as Failure,
  InvalidBundle,
  readValid,
  withBundleLock,
} from "./evidence-write.mjs";
import { ROOT, run } from "./sh.mjs";

/** The vendored CLI of this checkout as messages name it, and the command that restores it. */
const BUNDLE_SHOWN = "tools/vendor/aletha.mjs";
const RESTORE = `restore it: git checkout origin/main -- ${BUNDLE_SHOWN}`;

/** The keys a run holds as given to `run`, besides the ones the capture computes. */
const GIVEN = ["claim", "command", "expectExit", "expectOutput"];
const sameProof = (a, b) => GIVEN.every((key) => a[key] === b[key]);

/** The bundle's record of `issue` as it is now (read under the lock), or null without one. */
export function recordNow(issue) {
  return withBundleLock(ROOT, issue, () => readValid(ROOT, issue));
}

/** Whether `error` is a refusal of the lock of `withBundleLock` (held, or left by a dead pid). */
const lockRefusal = (error) =>
  error instanceof Failure &&
  !(error instanceof InvalidBundle) &&
  /^\.aletha\/\.cache\/evidence\/\d+\/lock (is held by|names)/.test(error.message);

/**
 * `recordNow` after the bundle wrote: a lock this cannot take (held over 10 s by another writer,
 * or left by a dead pid between the bundle's write and this read) is no fault of the bundle, and
 * the capture may well be written, so the refusal says that, with the lock's own next step,
 * instead of the lock's `nothing written`.
 */
export function readBack(issue) {
  try {
    return recordNow(issue);
  } catch (error) {
    if (!lockRefusal(error)) throw error;
    throw new Failure(
      `${BUNDLE_SHOWN} finished and may have written ${bundlePath(issue)}, but reading it back could not take its lock: ${error.message.replace("; nothing written", "")}`,
    );
  }
}

/** The transcript text of run `r`. */
export const transcriptOf = (r) => readFileSync(join(ROOT, r.transcript), "utf8");

/** The mtime (ns) of a repo-relative file, null when there is none. */
export function mtimeOf(path) {
  try {
    return statSync(join(ROOT, path), { bigint: true }).mtimeNs;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Why the outcome of the bundle is no verdict to trust, or null: an exit code other than 0 and 1
 * (a signal, a crash of the runtime), exit 1 with nothing on stdout (a stack trace is no
 * refusal), or what `judge(result)` finds wrong in the record. A record the bundle left invalid,
 * or a transcript it did not write, is wrong too; any other error (the lock held by another
 * writer, git failing) is no fault of the bundle and is thrown as it is.
 */
function outcomeProblem(result, judge) {
  if (result.code !== 0 && result.code !== 1) return "gave no verdict";
  if (result.code === 1 && result.stdout === "") return "printed no verdict";
  try {
    return judge(result);
  } catch (error) {
    const unreadable = error.code === "ENOENT" || error instanceof InvalidBundle;
    if (unreadable) return `its record cannot be read: ${error.message}`;
    throw error;
  }
}

/**
 * Passes `result`, what the vendored `aletha evidence <sub>` returned (`{ missing }` or
 * `{ code, stdout, stderr }`, as `tools/lib/bundle.mjs` gives it), through and returns its exit
 * code. The product's own refusal (exit 1 and a stderr line starting `evidence <sub>: `, also
 * after other lines on stdout or stderr: a lock refusal of `rerun` comes after its runs, a
 * debugger prints first) passes as it is; any other outcome must be one `outcomeProblem`
 * accepts, else this throws a Failure naming the bundle and the command that restores it.
 */
export function passThrough(sub, result, judge) {
  if (result.missing !== undefined) {
    throw new Failure(`${BUNDLE_SHOWN} is missing, so nothing ran; ${RESTORE}`);
  }
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  const refusal = result.stderr.split("\n").some((line) => line.startsWith(`evidence ${sub}: `));
  if (result.code === 1 && refusal) return 1;
  const problem = outcomeProblem(result, judge);
  if (problem !== null) {
    throw new Failure(`${BUNDLE_SHOWN} exited ${result.code} but ${problem}; ${RESTORE}`);
  }
  return result.code;
}

/**
 * What is wrong with the record after the product's `run` of `entry` exited `code`, or null:
 * `stored`, the run under its id as re-read, is this proof, its transcript was written (its mtime
 * is not `before`'s, so an earlier run of the same proof does not count), it is keyed to the
 * branch's change now, and its verdict against its transcript is the exit code's.
 */
export function capturedProblem({ issue, entry, before }, stored, code) {
  const where = `the run ${entry.id} in ${bundlePath(issue)}`;
  if (stored === undefined) return `${bundlePath(issue)} holds no run ${entry.id}`;
  if (!sameProof(stored, entry)) return `${where} is not this proof`;
  if (mtimeOf(stored.transcript) === before) return `it did not write ${stored.transcript}`;
  if (stored.changeHash !== changeKey()) return `${where} is not keyed to the branch's change now`;
  const passed = runFailure(stored, transcriptOf(stored)) === null;
  return passed === (code === 0) ? null : `${where} ${passed ? "passes" : "fails"}`;
}

/** `git status` of the working tree outside `.aletha/evidence/`, one line per untracked file. */
function treeStatus() {
  const out = run("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: ROOT }).stdout;
  return out
    .split("\n")
    .filter((line) => line !== "" && !line.slice(3).startsWith(".aletha/evidence/"));
}

/** What `rerun` needs from before the hand-over: the change key, the tree, each transcript's mtime. */
export function rerunBefore(stored) {
  const mtimes = new Map(stored.map((r) => [r.id, mtimeOf(r.transcript)]));
  return { key: changeKey(), status: treeStatus(), mtimes };
}

/** Ids of the product's `rerun` lines on `stdout` that end in `(transcript kept)`. */
function keptIds(stdout) {
  return new Set([...stdout.matchAll(/^[✔✖] (P\d+) .*\(transcript kept\)$/gmu)].map((m) => m[1]));
}

/**
 * The runs of `stored` the product's `rerun` answers for, as re-read, without those another
 * writer replaced while its proofs ran (#542): one whose rewrite it dropped (it names it on
 * stdout), one it reports as kept whose transcript was written anyway and whose record entry
 * changed too (a bundle that rewrote a transcript itself leaves the entry as stored, and is
 * judged), one with another claim, command or expectation. `lost`: ids gone from the record.
 */
function answeredRuns(stored, record, stdout, mtimes) {
  const dropped = new Set([...stdout.matchAll(/^(P\d+): rewrite dropped;/gm)].map((m) => m[1]));
  const kept = keptIds(stdout);
  const entry = (r) => record.runs.find((now) => now.id === r.id);
  const replaced = (r) =>
    kept.has(r.id) &&
    mtimeOf(r.transcript) !== mtimes.get(r.id) &&
    JSON.stringify(entry(r)) !== JSON.stringify(r);
  const pairs = stored.filter((r) => !dropped.has(r.id) && !replaced(r)).map((r) => [r, entry(r)]);
  return {
    lost: pairs.filter(([, now]) => now === undefined).map(([r]) => r.id),
    own: pairs.filter(([r, now]) => now !== undefined && sameProof(r, now)).map(([, now]) => now),
  };
}

/**
 * The refusal when the change key moved while `rerun`'s proofs ran: names the `git status` lines
 * that are new since `before` (or all, when a file already listed changed again).
 */
function treeMoved(before) {
  const now = treeStatus();
  const changed = now.filter((line) => !before.includes(line));
  const shown = (changed.length ? changed : now).slice(0, 5).join(", ");
  return new Failure(
    `the working tree changed while the proofs ran (git status: ${shown}), so the runs are not keyed to the branch's change now; a proof must leave the branch as it found it: fix it, then run again`,
  );
}

/**
 * What is wrong with the record after the product's `rerun` of `stored` exited `code`, or null:
 * it still holds every stored run, each the product answers for is keyed to the branch's change
 * now (`rerun` rewrites each that is not), a failing one means exit 1, and exit 1 means a failing
 * one unless the product re-ran runs it does not answer for, whose own verdict may be the
 * failure. A change key that moved since `before` (a proof changed the tree) is refused as that.
 */
export function rerunProblem(issue, { stored, before }, { code, stdout }) {
  const record = readBack(issue);
  if (record === null) return `${bundlePath(issue)} is gone`;
  const { lost, own } = answeredRuns(stored, record, stdout, before.mtimes);
  if (lost.length) return `${bundlePath(issue)} lost ${lost.join(", ")}`;
  const current = changeKey();
  if (current !== before.key) throw treeMoved(before.status);
  const stale = own.filter((r) => r.changeHash !== current).map((r) => r.id);
  if (stale.length) return `the runs ${stale.join(", ")} are not keyed to the branch's change now`;
  const failing = own.some((r) => runFailure(r, transcriptOf(r)) !== null);
  if (failing && code === 0) return "a run in the record fails";
  const skipped = own.length < stored.length;
  return !failing && code === 1 && !skipped ? "every run in the record passes" : null;
}

/** What is wrong with the product's `summary` of `runs` exiting `code` with `stdout`, or null. */
export function summaryProblem(runs, { code, stdout }) {
  if (code !== 0) return "a summary cannot fail";
  const missing = runs.filter((r) => !stdout.includes(`\n| ${r.id} | `)).map((r) => r.id);
  return missing.length ? `its summary has no row for ${missing.join(", ")}` : null;
}
