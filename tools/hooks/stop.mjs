// Stop gate for agent sessions: the hook entry of Claude Code (`.claude/settings.json`) and omp
// (`.omp/hooks/pre/trellis.ts`). It runs the vendored `trellis hook stop` of this checkout, which
// gates a ticket branch over `.trellis/gate.json`, and passes the harness's stdin in and the
// verdict out unchanged. It judges nothing itself; it only fails closed when the bundle gives no
// verdict.
// Usage: node tools/hooks/stop.mjs --harness claude|omp  (hook JSON on stdin; exit always 0)
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ROOT, run } from "../lib/sh.mjs";

export const BUNDLE = "tools/vendor/trellis.mjs";
/**
 * Above the gate's budget (`budgetSeconds` 150 in `.trellis/gate.json`), below the harnesses'
 * 180 s: a hook that runs over is ended here, so it can still say why.
 */
export const BUNDLE_TIMEOUT_MS = 170_000;
const HARNESSES = ["claude", "omp"];
/** Lines of the bundle's output a failure shows: the last ones, where an error ends. */
const MAX_CAUSE_LINES = 20;
const RESTORE =
  `restore it with \`git checkout origin/main -- ${BUNDLE}\` ` +
  "(`pnpm promote --check` says whether it is the build of this checkout's source)";

function readStdin() {
  if (process.stdin.isTTY) return "";
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Whether the harness marks this stop as a continuation the hook asked for. */
export function stopHookActive(stdin) {
  return parseJson(stdin)?.stop_hook_active === true;
}

/** `verdict` (`{ block, reason? }`) in the format of `harness`, as the bundle prints it. */
export function render(harness, verdict) {
  if (harness === "omp") return `${JSON.stringify(verdict)}\n`;
  return verdict.block ? `${JSON.stringify({ decision: "block", reason: verdict.reason })}\n` : "";
}

function isVerdict(harness, value) {
  if (harness === "claude") return value?.decision === "block" && typeof value.reason === "string";
  if (value?.block === false) return true;
  return value?.block === true && typeof value.reason === "string";
}

function tail(text) {
  const lines = text.trimEnd().split("\n");
  return lines.slice(-MAX_CAUSE_LINES).join("\n");
}

/**
 * Why the bundle's run `{ code, stdout, out }` (`run` of `tools/lib/sh.mjs`) gave no verdict for
 * `harness`, with the fix, or null when its stdout is one. Pure.
 */
export function bundleProblem(harness, { code, stdout, out }) {
  const command = `\`node ${BUNDLE} hook stop --harness ${harness}\``;
  if (code === 124) {
    const seconds = BUNDLE_TIMEOUT_MS / 1000;
    const fix = `find the check that hangs with \`node ${BUNDLE} gate run --changed\``;
    return `${command} did not finish within ${seconds} s; ${fix}`;
  }
  if (code !== 0) return `${command} failed (exit ${code}):\n${tail(out)}\n${RESTORE}`;
  if (harness === "claude" && stdout === "") return null;
  if (isVerdict(harness, parseJson(stdout))) return null;
  const printed = stdout.trim() === "" ? "nothing" : tail(stdout);
  return `${command} printed no ${harness} verdict:\n${printed}\n${RESTORE}`;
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

/** Runs the bundle of the checkout at `root` in its top level: the hook's `{ stdout, stderr }`. */
export function launch(harness, stdin, root = ROOT) {
  if (!fs.existsSync(path.join(root, BUNDLE))) {
    return failClosed(harness, `${BUNDLE} is missing; ${RESTORE}`, stopHookActive(stdin));
  }
  const args = [BUNDLE, "hook", "stop", "--harness", harness];
  const result = run("node", args, { cwd: root, input: stdin, timeout: BUNDLE_TIMEOUT_MS });
  const problem = bundleProblem(harness, result);
  if (problem !== null) return failClosed(harness, problem, stopHookActive(stdin));
  return { stdout: result.stdout, stderr: result.stderr };
}

function main() {
  const { values } = parseArgs({ options: { harness: { type: "string" } } });
  if (!HARNESSES.includes(values.harness)) {
    process.stderr.write("stop: usage: node tools/hooks/stop.mjs --harness claude|omp\n");
    return;
  }
  const { stdout, stderr } = launch(values.harness, readStdin());
  process.stdout.write(stdout);
  process.stderr.write(stderr);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`stop: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.exitCode = 0;
}
