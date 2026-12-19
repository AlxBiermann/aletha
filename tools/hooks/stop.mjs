// Stop gate for agent sessions: the hook entry of Claude Code (`.claude/settings.json`) and omp
// (`.omp/hooks/pre/aletha.ts`). It runs the vendored `aletha hook stop` of this checkout
// (`tools/vendor/aletha.mjs`), which gates a ticket branch over `.aletha/gate.json`, with the
// harness's stdin unchanged, and prints the verdict in the harness's format. It judges nothing
// itself; it only fails closed when the bundle gives no verdict.
// Usage: node tools/hooks/stop.mjs --harness claude|omp  (hook JSON on stdin; exit 0, or 2 on a
// usage error at a fresh stop; a SIGINT, SIGTERM or SIGHUP ends it by that signal, with no verdict)
import fs from "node:fs";
import { parseArgs } from "node:util";
import { runBundle } from "../lib/bundle.mjs";
import { ROOT, raise } from "../lib/sh.mjs";
import { BUNDLE } from "../promote.mjs";

/**
 * Above the gate's budget (`budgetSeconds` 150 in `.aletha/gate.json`), below the harnesses'
 * 180 s: a hook that runs over is ended here, so it can still say why.
 */
export const BUNDLE_TIMEOUT_MS = 170_000;
const HARNESSES = ["claude", "omp"];
const USAGE = "usage: node tools/hooks/stop.mjs --harness claude|omp";
/**
 * The bundle is always asked in omp's format, which prints a verdict for allow too
 * (`{"block":false}`); Claude Code's prints nothing then, which a bundle that exits 0 without
 * judging would print as well. Both codecs read the same stdin fields.
 */
const BUNDLE_ARGS = ["hook", "stop", "--harness", "omp"];
const COMMAND = `\`node ${BUNDLE} ${BUNDLE_ARGS.join(" ")}\``;
/** Lines of the bundle's output a failure shows: the last ones, where an error ends. */
const MAX_CAUSE_LINES = 20;
const RESTORE =
  `restore it with \`git checkout origin/main -- ${BUNDLE}\` ` +
  "(`pnpm promote --check` says whether it is the build of this checkout's source)";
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

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** Whether the harness marks this stop as a continuation the hook asked for. */
export function stopHookActive(stdin) {
  return parseJson(stdin)?.stop_hook_active === true;
}

/** `verdict` (`{ block, reason? }`) in the format of `harness`, as the product's codecs print it. */
export function render(harness, verdict) {
  if (harness === "omp") return `${JSON.stringify(verdict)}\n`;
  return verdict.block ? `${JSON.stringify({ decision: "block", reason: verdict.reason })}\n` : "";
}

function tail(text) {
  const trimmed = text.trim();
  if (trimmed === "") return "(no output)";
  return trimmed.split("\n").slice(-MAX_CAUSE_LINES).join("\n");
}

function asVerdict(value) {
  if (value?.block === false) return { block: false };
  if (value?.block === true && typeof value.reason === "string") {
    return { block: true, reason: value.reason };
  }
  return null;
}

/**
 * The verdict of the bundle's run `{ code, stdout, out }` (`run` of `tools/lib/sh.mjs`) as
 * `{ verdict }`, or `{ problem }`: why it gave none, with the fix. Pure.
 */
export function readVerdict({ code, stdout, out }) {
  if (code === 124) {
    const seconds = BUNDLE_TIMEOUT_MS / 1000;
    const hint = `find the check that hangs with \`node ${BUNDLE} gate run --changed\``;
    return { problem: `${COMMAND} did not finish within ${seconds} s:\n${tail(out)}\n${hint}` };
  }
  if (code !== 0) return { problem: `${COMMAND} failed (exit ${code}):\n${tail(out)}\n${RESTORE}` };
  const verdict = asVerdict(parseJson(stdout));
  if (verdict !== null) return { verdict };
  return { problem: `${COMMAND} printed no verdict:\n${tail(stdout)}\n${RESTORE}` };
}

/**
 * The output when the bundle gave no verdict (`problem`): a fresh stop is held with the problem,
 * a continuation goes with it on stderr, so a broken bundle stops a session once and never traps
 * it. Pure.
 */
export function failClosed(harness, problem, active) {
  if (active) {
    return { stdout: render(harness, { block: false }), stderr: `stop: ${problem}\n` };
  }
  const reason =
    `stop: the stop gate could not judge this session: ${problem}\n\n` +
    "Only this fresh stop is held; the next one goes through.";
  return { stdout: render(harness, { block: true, reason }), stderr: "" };
}

/**
 * The hook's `{ stdout, stderr }` for the bundle's run `result` (`launch`), or `{ signal }` when a
 * signal to this process ended it: nothing to print, the hook ends by that signal. The gate gave
 * no verdict, and the harness that sent the signal reads none: omp's `spawnSync` timeout closes
 * the hook's pipes, so even a line on stderr would fail with EPIPE.
 */
function answer(harness, stdin, result) {
  if (result.signal !== undefined) return { signal: result.signal };
  if (result.missing) {
    return failClosed(harness, `${BUNDLE} is missing; ${RESTORE}`, stopHookActive(stdin));
  }
  const { verdict, problem } = readVerdict(result);
  if (problem !== undefined) return failClosed(harness, problem, stopHookActive(stdin));
  return { stdout: render(harness, verdict), stderr: result.stderr };
}

/**
 * Runs the bundle of the checkout at `root` in its top level: a promise of the hook's `answer`.
 * A SIGINT, SIGTERM or SIGHUP to this process meanwhile is passed on to the bundle, which ends
 * its checks, before the hook answers (#532).
 */
export function launch(harness, stdin, root = ROOT) {
  const options = { input: stdin, timeout: BUNDLE_TIMEOUT_MS, signals: true };
  const result = runBundle(BUNDLE_ARGS, root, root, options);
  return Promise.resolve(result).then((settled) => answer(harness, stdin, settled));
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

function unexpected(error) {
  const kind = error instanceof Error ? error.name : "exception";
  return `unexpected ${kind} in hook launcher`;
}

async function invoke(stdin) {
  const harness = harnessArg();
  if (harness === null) return { problem: USAGE };
  return launch(harness, stdin);
}

async function main() {
  const stdin = readStdin();
  const result = await invoke(stdin).catch((error) => ({ problem: unexpected(error) }));
  if (result.problem !== undefined) {
    // A usage error or unexpected launcher failure left no verdict. Exit 2 holds a fresh
    // stop in both harnesses, but a known continuation must still be able to finish.
    process.stderr.write(`stop: ${result.problem}\n`);
    if (!stopHookActive(stdin)) process.exitCode = 2;
    return;
  }
  const { stdout, stderr, signal } = result;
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
    // Even the continuation marker could not be established. Never silently allow the stop.
    process.stderr.write(`stop: ${unexpected(error)}\n`);
    process.exitCode = 2;
  }
}
