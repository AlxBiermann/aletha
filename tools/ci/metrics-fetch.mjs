// CLI of the fetch step of the scheduled job `metrics` (.github/workflows/metrics.yml):
//   node tools/ci/metrics-fetch.mjs -- <command> [args…]
// Runs the command (there `node packages/cli/src/bin.ts metrics fetch … --out <file>`; its
// `--out` names the snapshot) with this process's environment, passes its stdout and stderr
// through, and judges it (docs/architecture/metrics-daily-run.md). Exit 0 for a complete fetch,
// and for one GitHub's rate limit stopped: then a `::warning::` line and a note in
// `$GITHUB_STEP_SUMMARY` saying what the next run does. A stop in a listing that left a snapshot
// of fewer days than the one before puts the earlier one back (unless that is two or more days
// older), so the cache keeps the longer one. On exit 0 it writes `until=<day>` to `$GITHUB_OUTPUT`:
// the last day the snapshot holds completely, so the CSV rows end there. Exit 1 with
// `::error::metrics fetch failed: …` for anything else, also for exit 0 without the command's
// `fetched` line. Prints nothing of the environment.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const USAGE =
  "usage: node tools/ci/metrics-fetch.mjs -- <command> [args…] (the command names its snapshot with --out <file>)";
/** The first line of a complete `metrics fetch`. */
const FETCHED = /^fetched \d+ merged PRs and \d+ workflow runs .*$/m;
/** A rate limit on the jobs calls: the snapshot is written, some runs lack jobs; exit 0. */
const JOBS_LIMIT = /^rate limit reached: \d+ runs without jobs; fetch again after .+$/m;
/** A rate limit on the PR list, a runs listing or an attempt: exit 1, first line on stderr. */
const LIST_LIMIT = /^metrics fetch: .+ rate limit reached after \d+ API calls; .+$/;

/** What the next run does, by how the rate-limit stop left the snapshot. */
export const NEXT = {
  jobs: "The snapshot holds every run; those without jobs get them on the next run, which restores this snapshot from the cache.",
  partial:
    "The snapshot covers only the days named above; the next run restores it from the cache and fetches the rest.",
  "kept-previous":
    "This fetch wrote a snapshot of fewer days than the one restored from the cache, so the restored one was put back; the next run restores it and fetches again.",
  unchanged:
    "Nothing was written; the snapshot restored from the cache stays, and the next run fetches again.",
  none: "Nothing was written and there is no snapshot yet, so the CI columns stay empty; the next run starts over.",
};

/** `text` safe as the message of a workflow command (`::warning::<text>`). */
export function commandText(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

/** The job-summary note: the command's own `lines`, then what the next run does (`outcome`). */
export function limitNote(lines, outcome) {
  return [
    "### Metrics fetch stopped at GitHub's rate limit",
    "",
    "```text",
    ...lines,
    "```",
    "",
    `${NEXT[outcome]} Columns of days the snapshot does not cover stay empty.`,
    "",
  ];
}

const failed = (why) => ({
  code: 1,
  stop: null,
  lines: [],
  annotation: `::error::metrics fetch failed: ${why}`,
});

const stopped = (stop, lines) => ({
  code: 0,
  stop,
  lines,
  annotation: `::warning::${commandText(`metrics fetch stopped at the rate limit: ${lines.join(" ")}`)}`,
});

/**
 * The verdict on one run of the fetch command: its exit `code` (null when a signal ended it),
 * `stdout` and `stderr`. Returns `{ code, stop, lines, annotation }`: the exit code of this
 * script; where the rate limit stopped the fetch (`jobs`, `listing`, or null); the command's lines
 * about it; the workflow command line to print (null for none). Pure.
 */
export function fetchVerdict({ code, stdout, stderr }) {
  if (code === 0) {
    if (!FETCHED.test(stdout)) return failed("exit 0 without its `fetched` line");
    const limit = JOBS_LIMIT.exec(stdout)?.[0];
    if (limit === undefined) return { code: 0, stop: null, lines: [], annotation: null };
    return stopped("jobs", [limit]);
  }
  const lines = stderr.split("\n").filter((line) => line !== "");
  if (code === 1 && LIST_LIMIT.test(lines[0] ?? "")) return stopped("listing", lines);
  return failed(code === null ? "ended by a signal" : `exit ${String(code)}`);
}

/** The string `key` of a snapshot's text, or null when it has none. */
function fieldOf(text, key) {
  if (text === null) return null;
  let snapshot;
  try {
    snapshot = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const value = snapshot?.[key];
  return typeof value === "string" ? value : null;
}

/** How much older the restored snapshot may be than the new one and still be put back. */
const KEEP_PREVIOUS_MS = 2 * 86_400_000;

/**
 * True when the snapshot `before` reaches further back than `after` (or `after` has no `since`)
 * and was not fetched two or more days before it.
 */
function previousIsLonger(before, after) {
  const earlier = fieldOf(before, "since");
  const now = fieldOf(after, "since");
  if (earlier === null) return false;
  if (now === null) return true;
  const fetched = (text) => Date.parse(fieldOf(text, "fetchedAt") ?? "");
  const older = fetched(after) - fetched(before) >= KEEP_PREVIOUS_MS;
  return earlier < now && !older;
}

/**
 * How a stop in a listing left the snapshot, from its text `before` and `after` the command (null:
 * no file). Returns `{ outcome, restore }`, a key of `NEXT` and whether to put `before` back: when
 * the command wrote a snapshot that starts later than the one before (fewer days) and the one
 * before is not two or more days older, so repeated stops still move the snapshot forward. Pure.
 */
export function listingOutcome(before, after) {
  if (after === before) return { outcome: before === null ? "none" : "unchanged", restore: false };
  if (after === null) return { outcome: "unchanged", restore: true };
  if (previousIsLonger(before, after)) return { outcome: "kept-previous", restore: true };
  return { outcome: "partial", restore: false };
}

/** The UTC day before the instant `ms`, `YYYY-MM-DD`. */
const dayBefore = (ms) => new Date(ms - 86_400_000).toISOString().slice(0, 10);

/**
 * The last UTC day the CSV rows may end with: the day before `now`, and no later than the day
 * before the snapshot's `fetchedAt` (`text`; null: no snapshot), whose own day it holds only up to
 * the fetch. Pure.
 */
export function lastCompleteDay(text, now) {
  const yesterday = dayBefore(now.getTime());
  const fetched = Date.parse(fieldOf(text, "fetchedAt") ?? "");
  if (Number.isNaN(fetched)) return yesterday;
  const covered = dayBefore(fetched);
  return covered < yesterday ? covered : yesterday;
}

/** The command after `--`, or null when the arguments are anything else. */
export function commandArgs(args) {
  return args[0] === "--" && args.length > 1 && args[1] !== "" ? args.slice(1) : null;
}

/** The value of `--out` in the command `args`, or null without one. */
export function outArg(args) {
  const at = args.indexOf("--out");
  const value = at === -1 ? undefined : args[at + 1];
  return value === undefined || value === "" ? null : value;
}

/** The text of the file at `path`, or null when there is none. */
function readOrNull(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** Runs `command`, streaming its output through; resolves to `{ code, stdout, stderr }`. */
function runCommand([command, ...args]) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      process.stderr.write(chunk);
    });
    child.on("error", (error) => {
      stderr += `${error.message}\n`;
      process.stderr.write(`${error.message}\n`);
    });
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

/** After a rate-limit stop: puts the longer snapshot back if needed, prints and notes the outcome. */
function settle(verdict, out, before) {
  let outcome = "jobs";
  if (verdict.stop === "listing") {
    const result = listingOutcome(before, readOrNull(out));
    if (result.restore) writeFileSync(out, before);
    outcome = result.outcome;
  }
  console.log(`metrics-fetch: ${NEXT[outcome]}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `${limitNote(verdict.lines, outcome).join("\n")}\n`);
}

async function main(argv) {
  const command = commandArgs(argv);
  const out = command === null ? null : outArg(command);
  if (out === null) {
    console.error(USAGE);
    return 1;
  }
  const before = readOrNull(out);
  const verdict = fetchVerdict(await runCommand(command));
  console.log(verdict.annotation ?? "metrics-fetch: complete");
  if (verdict.stop !== null) settle(verdict, out, before);
  if (verdict.code !== 0) return verdict.code;
  // The day the rows end with: the CSV steps read it as this step's output `until`.
  const until = lastCompleteDay(readOrNull(out), new Date());
  console.log(`metrics-fetch: rows end ${until}`);
  const output = process.env.GITHUB_OUTPUT;
  if (output) appendFileSync(output, `until=${until}\n`);
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
