// CLI of the fetch step of the scheduled job `metrics` (.github/workflows/metrics.yml):
//   node tools/ci/metrics-fetch.mjs -- <command> [args…]
// Runs the command (there `node packages/cli/src/bin.ts metrics fetch …`) with this process's
// environment, passes its stdout and stderr through, and judges it (docs/architecture.md,
// "Daily metrics run"). Exit 0 for a complete fetch, and for one GitHub's rate limit stopped: then
// a `::warning::` line and a note in `$GITHUB_STEP_SUMMARY`, since the next run continues from the
// snapshot. Exit 1 with `::error::metrics fetch failed …` for anything else, also for exit 0
// without the command's `fetched` line. Prints nothing of the environment.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";

const USAGE = "usage: node tools/ci/metrics-fetch.mjs -- <command> [args…]";
/** The first line of a complete `metrics fetch`. */
const FETCHED = /^fetched \d+ merged PRs and \d+ workflow runs .*$/m;
/** A rate limit on the jobs calls: the snapshot is written, some runs lack jobs; exit 0. */
const JOBS_LIMIT = /^rate limit reached: \d+ runs without jobs; fetch again after .+$/m;
/** A rate limit on the PR list, a runs listing or an attempt: exit 1, first line on stderr. */
const LIST_LIMIT = /^metrics fetch: .+ rate limit reached after \d+ API calls; .+$/;

/** `text` safe as the message of a workflow command (`::warning::<text>`). */
export function commandText(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

/** The job-summary note for a fetch the rate limit stopped; `lines` are the command's own. */
function limitNote(lines) {
  return [
    "### Metrics fetch stopped at GitHub's rate limit",
    "",
    "```text",
    ...lines,
    "```",
    "",
    "The CSVs use what the snapshot holds; columns of days it does not cover stay empty. The next",
    "run restores this snapshot from the cache and continues where this one stopped.",
    "",
  ];
}

const failed = (why) => ({
  code: 1,
  annotation: `::error::metrics fetch failed: ${why}`,
  note: [],
});

/**
 * The verdict on one run of the fetch command: its exit `code` (null when a signal ended it),
 * `stdout` and `stderr`. Returns `{ code, annotation, note }`: the exit code of this script, the
 * workflow command line to print (null for none) and the job-summary lines (empty for none). Pure.
 */
export function fetchVerdict({ code, stdout, stderr }) {
  if (code === 0) {
    if (!FETCHED.test(stdout)) return failed("exit 0 without its `fetched` line");
    const limit = JOBS_LIMIT.exec(stdout)?.[0];
    if (limit === undefined) return { code: 0, annotation: null, note: [] };
    return {
      code: 0,
      annotation: `::warning::${commandText(`metrics fetch stopped at the rate limit: ${limit}`)}`,
      note: limitNote([limit]),
    };
  }
  const lines = stderr.split("\n").filter((line) => line !== "");
  if (code === 1 && LIST_LIMIT.test(lines[0] ?? "")) {
    return {
      code: 0,
      annotation: `::warning::${commandText(`metrics fetch stopped at the rate limit: ${lines.join(" ")}`)}`,
      note: limitNote(lines),
    };
  }
  return failed(code === null ? "ended by a signal" : `exit ${String(code)}`);
}

/** The command after `--`, or null when the arguments are anything else. */
export function commandArgs(args) {
  return args[0] === "--" && args.length > 1 && args[1] !== "" ? args.slice(1) : null;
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

async function main(argv) {
  const command = commandArgs(argv);
  if (command === null) {
    console.error(USAGE);
    return 1;
  }
  const verdict = fetchVerdict(await runCommand(command));
  if (verdict.annotation !== null) console.log(verdict.annotation);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (verdict.note.length > 0 && summary) appendFileSync(summary, `${verdict.note.join("\n")}\n`);
  return verdict.code;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
