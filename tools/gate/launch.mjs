// `pnpm gate` and `.githooks/pre-push` (#385): runs the vendored `trellis gate run` of this
// checkout (`tools/vendor/trellis.mjs`) over its `.trellis/gate.json`, with this checkout's top
// level as working directory, so bundle, config and the Stage 0 scripts the rows call all come
// from the judge, and prints the bundle's output. It judges nothing itself; it only fails closed:
// exit 0 only when the bundle exits 0 and its last line is `gate: GREEN`.
// Usage: node tools/gate/launch.mjs [flags of `trellis gate run`: --only a,b, --phase static|exec,
// --root <dir>, --fix, --durations, --budget <s>, …]
import { resolve } from "node:path";
import { runBundle } from "../lib/bundle.mjs";
import { ROOT } from "../lib/sh.mjs";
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
const STACK_FRAME = /^\s+at /m;
const COMMAND = `\`node ${BUNDLE} gate run\``;
export const RESTORE =
  `restore it with \`git checkout origin/main -- ${BUNDLE}\` ` +
  "(`pnpm promote --check` says whether it is the build of this checkout's source)";

/** `value` of `--root` resolved against `cwd`; an empty one stays empty for the bundle to refuse. */
const absolute = (value, cwd) => (value === "" ? value : resolve(cwd, value));

/**
 * The bundle's arguments for the launcher's `args`: `gate run`, each `--root` resolved against
 * `cwd` (the bundle runs in this checkout), `--budget` 1200 unless given, and no bare `--`
 * (Stage 0 skipped it; the bundle would read the flags after it as operands). Pure.
 */
export function bundleArgs(args, cwd) {
  const out = ["gate", "run"];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--root" && i + 1 < args.length) out.push(arg, absolute(args[++i], cwd));
    else if (arg.startsWith("--root=")) out.push(`--root=${absolute(arg.slice(7), cwd)}`);
    else if (arg !== "--") out.push(arg);
  }
  const budget = out.some((arg) => arg === "--budget" || arg.startsWith("--budget="));
  return budget ? out : [...out, "--budget", String(BUDGET_SECONDS)];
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

/**
 * Runs the bundle of the checkout at `root` for `args`: the exit code and the output in the order
 * to print it, each `{ stream: "stdout" | "stderr", text }`. The bundle's stderr comes first, so a
 * report's verdict stays the last line of a joined output; a launcher's cause comes last.
 */
export function launch(args, cwd = process.cwd(), root = ROOT) {
  const result = runBundle(bundleArgs(args, cwd), root, root);
  if (result.missing) {
    return {
      code: 1,
      output: [{ stream: "stderr", text: `gate: ${BUNDLE} is missing; ${RESTORE}\n` }],
    };
  }
  const { code, problem } = readOutcome(result);
  const stdout = { stream: "stdout", text: result.stdout };
  const stderr = { stream: "stderr", text: result.stderr };
  if (problem === undefined) return { code, output: [stderr, stdout] };
  return { code, output: [stdout, stderr, { stream: "stderr", text: `gate: ${problem}\n` }] };
}

if (import.meta.main) {
  const { code, output } = launch(process.argv.slice(2));
  for (const { stream, text } of output) process[stream].write(text);
  process.exitCode = code;
}
