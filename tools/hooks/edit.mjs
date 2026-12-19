// Post-edit feedback for agent sessions (#624, PRD J2 step 3): the hook entry of Claude Code's
// `PostToolUse` (`.claude/settings.json`) and omp's `tool_result` (`.omp/hooks/pre/aletha.ts`).
// It runs the vendored `aletha hook edit` of this checkout (`tools/vendor/aletha.mjs`), which runs
// the `edit` commands of `.aletha/gate.json` (format, lint, ratchet) over the files the tool just
// edited, with the harness's stdin unchanged, and passes its answer on: the findings as context
// for the agent. It never blocks, the edit has happened: a bundle that is missing, fails or runs
// over gives no context and its cause on stderr, and the stop gate judges the tree as before.
// Usage: node tools/hooks/edit.mjs --harness claude|omp  (hook JSON on stdin; exit 0; a SIGINT,
// SIGTERM or SIGHUP is passed on to the bundle and ends the hook by that signal, with no answer)
import fs from "node:fs";
import { parseArgs } from "node:util";
import { runBundle } from "../lib/bundle.mjs";
import { ROOT, raise } from "../lib/sh.mjs";
import { BUNDLE } from "../promote.mjs";

/**
 * Above the bundle's own budget for the edit run (`aletha hook edit --budget`, 20 s), below the
 * harnesses' 30 s: a bundle that runs over is ended here, and the edit goes on without context.
 */
export const BUNDLE_TIMEOUT_MS = 25_000;
const HARNESSES = ["claude", "omp"];
const USAGE = "usage: node tools/hooks/edit.mjs --harness claude|omp";
/** Lines of the bundle's output a failure shows: the last ones, where an error ends. */
const MAX_CAUSE_LINES = 20;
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

function tail(text) {
  const trimmed = text.trim();
  if (trimmed === "") return "(no output)";
  return trimmed.split("\n").slice(-MAX_CAUSE_LINES).join("\n");
}

/**
 * The hook's `{ stdout, stderr }` for the bundle's run `result` under `harness`: the bundle's
 * answer when it exited 0, else nothing on stdout and why on stderr, with the end of its output;
 * `{ signal }` when a signal to this process ended the run, which ends the hook too. Pure.
 */
export function answer(harness, result) {
  if (result.signal !== undefined) return { signal: result.signal };
  const command = `node ${BUNDLE} hook edit --harness ${harness}`;
  if (result.missing) return { stdout: "", stderr: `edit: ${result.missing}\n` };
  if (result.code === 124) {
    const seconds = BUNDLE_TIMEOUT_MS / 1000;
    const why = `did not finish within ${seconds} s`;
    return { stdout: "", stderr: `edit: ${command} ${why}:\n${tail(result.out)}\n` };
  }
  if (result.code !== 0) {
    const why = `failed (exit ${result.code})`;
    return { stdout: "", stderr: `edit: ${command} ${why}:\n${tail(result.out)}\n` };
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

/**
 * Runs the bundle of the checkout at `root` with the harness's `stdin`: a promise of the hook's
 * `answer`. A SIGINT, SIGTERM or SIGHUP to this process meanwhile is passed on to the bundle,
 * which ends its checks (#532), so a harness that gives up on the hook leaves no checks running.
 */
export function launch(harness, stdin, root = ROOT) {
  const options = { input: stdin, timeout: BUNDLE_TIMEOUT_MS, signals: true };
  // An array literal, so tools/lib/bundle-callers.test.mjs reads the subcommand.
  const result = runBundle(["hook", "edit", "--harness", harness], root, root, options);
  return Promise.resolve(result).then((settled) => answer(harness, settled));
}

/** `--harness`, or null after a usage error. */
function harnessArg() {
  let args;
  try {
    args = parseArgs({ options: { harness: { type: "string" } } });
  } catch (error) {
    if (error instanceof Error && USAGE_ERRORS.includes(error.code)) return null;
    throw error;
  }
  const { harness } = args.values;
  return HARNESSES.includes(harness) ? harness : null;
}

async function main() {
  const stdin = readStdin();
  const harness = harnessArg();
  if (harness === null) {
    process.stderr.write(`edit: ${USAGE}\n`);
    return;
  }
  const { stdout, stderr, signal } = await launch(harness, stdin);
  if (signal !== undefined) {
    raise(signal);
    return;
  }
  process.stdout.write(stdout);
  process.stderr.write(stderr);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const kind = error instanceof Error ? error.name : "exception";
    process.stderr.write(`edit: unexpected ${kind} in hook launcher\n`);
  }
}
