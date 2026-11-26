// `pnpm gate` and `.githooks/pre-push` (#385): runs the vendored `aletha gate run` of this
// checkout (`tools/vendor/aletha.mjs`) over its `.aletha/gate.json`, with this checkout's top
// level as working directory, so bundle, config and the Stage 0 scripts the rows call all come
// from the judge, and prints the bundle's output. It judges nothing itself; it only fails closed:
// exit 0 only when the bundle exits 0 and its last line is `gate: GREEN`.
// Usage: node tools/gate/launch.mjs [flags of `aletha gate run`: --only a,b, --phase static|exec,
// --root <dir>, --fix, --durations, --budget <s>, …]
import { resolve } from "node:path";
import { runBundle } from "../lib/bundle.mjs";
import { ROOT, raise } from "../lib/sh.mjs";
import { BUNDLE } from "../promote.mjs";

/**
 * Seconds the gate may take unless the caller passes `--budget`: `gate-exec`'s
 * `timeout-minutes: 20` (#247). The config's `budgetSeconds` (150) is the stop hook's limit; under
 * it `gate-exec`'s `test` check alone (120 to 356 s on the runner) would time out.
 */
export const BUDGET_SECONDS = 1200;
const GREEN = "gate: GREEN";
const RED = /^gate: RED \(.+\)$/;
/** A line of a stack trace: a crash, not a refusal. */
const STACK_FRAME = /^[ \t]+at /m;
/** How the bundle's usage for `gate run` starts: the answer to `--help`, which runs no gate. */
const USAGE = "Usage: aletha gate run ";
const COMMAND = `\`node ${BUNDLE} gate run\``;
export const RESTORE =
  `restore it with \`git checkout origin/main -- ${BUNDLE}\` ` +
  "(`pnpm promote --check` says whether it is the build of this checkout's source)";

/** `value` of `--root` resolved against `cwd`; an empty one stays empty for the bundle to refuse. */
const absolute = (value, cwd) => (value === "" ? value : resolve(cwd, value));

/**
 * The bundle's arguments for the launcher's `args`: `gate run`, `--budget` 1200 unless given, then
 * `args` with each `--root` resolved against `cwd` (the bundle runs in this checkout) and without a
 * bare `--` (Stage 0 skipped it; the bundle would read the flags after it as operands). The default
 * budget goes first, so a value flag at the end stays without its value and is refused. Pure.
 */
export function bundleArgs(args, cwd) {
  const flags = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--root" && i + 1 < args.length) flags.push(arg, absolute(args[++i], cwd));
    else if (arg.startsWith("--root=")) flags.push(`--root=${absolute(arg.slice(7), cwd)}`);
    else if (arg !== "--") flags.push(arg);
  }
  const given = flags.some((arg) => arg === "--budget" || arg.startsWith("--budget="));
  return ["gate", "run", ...(given ? [] : ["--budget", String(BUDGET_SECONDS)]), ...flags];
}

const lastLine = (text) => text.trimEnd().split("\n").at(-1) ?? "";

/**
 * Whether the bundle's run `{ code, stdout, stderr, out }` (`run` of `tools/lib/sh.mjs`) is a
 * refusal of the flags or the config: exit 1, nothing on stdout, a message on stderr that is no
 * stack trace, and no note of `run` (a signal or a spawn error). Pure.
 */
function refused({ code, stdout, stderr, out }) {
  const message = stderr.trim() !== "" && !STACK_FRAME.test(stderr);
  return code === 1 && stdout === "" && out === stderr && message;
}

/**
 * The launcher's exit code for the bundle's run `{ code, stdout, stderr, out }`, and `problem`
 * when the bundle gave no verdict: exit 0 needs `gate: GREEN` as the last line, exit 1 a
 * `gate: RED (<ids>)` last line or a refusal; anything else is red with its cause. Pure.
 */
export function readOutcome(result) {
  const { code, stdout, stderr, out } = result;
  const last = lastLine(stdout);
  if (code === 0 && last === GREEN) return { code: 0 };
  if (code === 1 && (RED.test(last) || refused(result))) return { code: 1 };
  const note = out.slice(stdout.length + stderr.length).trim();
  const cause =
    code === 0 ? `exited 0 without "${GREEN}" as its last line` : `failed (exit ${code})`;
  return { code: 1, problem: `${COMMAND} ${cause}${note === "" ? "" : ` (${note})`}; ${RESTORE}` };
}

/** Flags that ask the bundle for its usage instead of a gate run. */
const HELP = ["-h", "--help"];

/** Whether the bundle answered a request for help with its usage and ran no gate. Pure. */
function usage(args, { code, stdout }) {
  const asked = args.some((arg) => HELP.includes(arg));
  return asked && code === 0 && stdout.startsWith(USAGE) && !/^gate: /m.test(stdout);
}

/**
 * The launcher's exit code and output for the bundle's run `result` (`launch`): each
 * `{ stream: "stdout" | "stderr", text }` in the order to print it. The bundle's stderr comes
 * first, so a report's verdict stays the last line of a joined output; a launcher's cause comes
 * last. The bundle's usage, its answer to `--help`, passes with exit 0. A run this process ended
 * by passing on a signal exits with that signal's code and says that no verdict came. Pure.
 */
function outcome(args, result) {
  if (result.missing) {
    return {
      code: 1,
      output: [{ stream: "stderr", text: `gate: ${BUNDLE} is missing; ${RESTORE}\n` }],
    };
  }
  const stdout = { stream: "stdout", text: result.stdout };
  const stderr = { stream: "stderr", text: result.stderr };
  if (result.signal !== undefined) {
    const note = `gate: ended by ${result.signal}, passed on to ${COMMAND}; no verdict\n`;
    const output = [stderr, stdout, { stream: "stderr", text: note }];
    return { code: result.code, signal: result.signal, output };
  }
  if (usage(args, result)) return { code: 0, output: [stderr, stdout] };
  const { code, problem } = readOutcome(result);
  if (problem === undefined) return { code, output: [stderr, stdout] };
  return { code, output: [stdout, stderr, { stream: "stderr", text: `gate: ${problem}\n` }] };
}

/**
 * Runs the bundle of the checkout at `root` for `args`: its `outcome`, synchronously without
 * `options.signals`. With `options.signals` (the command line, #532) it returns a promise of the
 * `outcome`, and the first SIGINT, SIGTERM or SIGHUP to this process is passed on to the bundle,
 * which ends its checks; the `outcome` then names that `signal`, for the caller to end by it.
 */
export function launch(args, cwd = process.cwd(), root = ROOT, options = {}) {
  const result = runBundle(bundleArgs(args, cwd), root, root, options);
  if (options.signals !== true) return outcome(args, result);
  return Promise.resolve(result).then((settled) => outcome(args, settled));
}

if (import.meta.main) {
  const options = { signals: true };
  const { code, signal, output } = await launch(
    process.argv.slice(2),
    process.cwd(),
    ROOT,
    options,
  );
  for (const { stream, text } of output) process[stream].write(text);
  process.exitCode = code;
  if (signal !== undefined) raise(signal);
}
