// Session-start record for agent sessions (#734, docs/architecture/session-start.md): the hook
// entry of Claude Code's `SessionStart` (`.claude/settings.json`) and omp's `session_start` and
// `session_switch` (`.omp/hooks/pre/aletha.ts`). It runs the vendored `aletha hook start` of this
// checkout (`tools/vendor/aletha.mjs`), which records the fingerprint of the work tree the session
// starts on, so the stop hook lets a session that changed nothing stop, with the harness's stdin
// unchanged. It prints nothing on stdout (Claude Code adds a `SessionStart` hook's stdout to the
// session's context) and never blocks a session: a bundle that is missing, fails or runs over
// leaves one line on stderr, and the stop hook gates the session as one without a record.
// Usage: node tools/hooks/start.mjs --harness claude|omp  (hook JSON on stdin; exit 0; a SIGINT,
// SIGTERM or SIGHUP is passed on to the bundle and ends the hook by that signal)
import fs from "node:fs";
import { parseArgs } from "node:util";
import { runBundle } from "../lib/bundle.mjs";
import { ROOT, raise } from "../lib/sh.mjs";
import { BUNDLE } from "../promote.mjs";

/** Below both harnesses' 30 s for the hook: a bundle that runs over is ended here. */
export const BUNDLE_TIMEOUT_MS = 25_000;
const HARNESSES = ["claude", "omp"];
const USAGE = "usage: node tools/hooks/start.mjs --harness claude|omp";
/**
 * Both harnesses send the session id as `session_id`, so the bundle is always asked in omp's
 * format, as the stop launcher does.
 */
const COMMAND = `node ${BUNDLE} hook start --harness omp`;
const READ_ERRORS = [
  "ERR_ACCESS_DENIED",
  "ERR_FS_EISDIR",
  "ERR_FS_FILE_TOO_LARGE",
  "ERR_STRING_TOO_LONG",
];
const USAGE_ERRORS = [
  "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
  "ERR_PARSE_ARGS_UNKNOWN_OPTION",
  "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL",
];

function readStdin() {
  if (process.stdin.isTTY) return "";
  try {
    return fs.readFileSync(0, "utf8");
  } catch (error) {
    if (error instanceof Error && ("syscall" in error || READ_ERRORS.includes(error.code)))
      return "";
    throw error;
  }
}

/** The last non-empty line of `text`, or "(no output)": one line per failure. */
function lastLine(text) {
  const lines = text.trim().split("\n");
  return lines.at(-1)?.trim() || "(no output)";
}

/**
 * The hook's `{ stdout, stderr }` for the bundle's run `result`: never anything on stdout; the
 * bundle's stderr when it exited 0, else one line saying why; `{ signal }` when a signal to this
 * process ended the run, which ends the hook too. Pure.
 */
export function answer(result) {
  if (result.signal !== undefined) return { signal: result.signal };
  if (result.missing) return { stdout: "", stderr: `start: ${result.missing}\n` };
  if (result.code === 124) {
    const seconds = BUNDLE_TIMEOUT_MS / 1000;
    const why = `did not finish within ${seconds} s: ${lastLine(result.out)}`;
    return { stdout: "", stderr: `start: ${COMMAND} ${why}\n` };
  }
  if (result.code !== 0) {
    const why = `failed (exit ${result.code}): ${lastLine(result.out)}`;
    return { stdout: "", stderr: `start: ${COMMAND} ${why}\n` };
  }
  return { stdout: "", stderr: result.stderr };
}

/**
 * Runs the bundle of the checkout at `root` in its top level with the harness's `stdin`: a
 * promise of the hook's `answer`. A SIGINT, SIGTERM or SIGHUP to this process meanwhile is passed
 * on to the bundle (#532).
 */
export function launch(stdin, root = ROOT) {
  const options = { input: stdin, timeout: BUNDLE_TIMEOUT_MS, signals: true };
  // An array literal, so tools/lib/bundle-callers.test.mjs reads the subcommand.
  const result = runBundle(["hook", "start", "--harness", "omp"], root, root, options);
  return Promise.resolve(result).then(answer);
}

/** Whether `--harness` names a harness; false after a usage error. */
function harnessArg() {
  let args;
  try {
    args = parseArgs({ options: { harness: { type: "string" } } });
  } catch (error) {
    if (error instanceof Error && USAGE_ERRORS.includes(error.code)) return false;
    throw error;
  }
  return HARNESSES.includes(args.values.harness);
}

async function main() {
  const stdin = readStdin();
  if (!harnessArg()) {
    process.stderr.write(`start: ${USAGE}\n`);
    return;
  }
  const { stderr, signal } = await launch(stdin);
  if (signal !== undefined) {
    raise(signal);
    return;
  }
  process.stderr.write(stderr);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const kind = error instanceof Error ? error.name : "exception";
    process.stderr.write(`start: unexpected ${kind} in hook launcher\n`);
  }
}
