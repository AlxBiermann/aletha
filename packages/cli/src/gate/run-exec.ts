import type { ResultLine } from "@aletha/core";
import { runShell } from "../process/index.ts";
import type { ProcessGroups, ShellRun } from "../process/index.ts";
import type { CheckResult } from "./run-report.ts";

/** What the runner reports a check under: its id, its fix, and a built-in's result line. */
export interface ExecCheck {
  readonly id: string;
  readonly fix?: string | undefined;
  /** Exit 0 is green only with this line in the output (a built-in; fail closed). */
  readonly expect?: ResultLine | undefined;
}

/** Added to every check's environment, so tools print plain text (Stage 0's `TOOL_ENV`). */
const COLOR_OFF = { NO_COLOR: "1", FORCE_COLOR: "0" };

/** A check printing more than this is stopped: the report could not hold it anyway. */
const MAX_OUTPUT_CHARS = 256 * 1024 * 1024;

/** The `fix` line of a check that ran out of the gate's budget, instead of its own. */
const BUDGET_FIX =
  'make the check faster, narrow it with "files" and "changed", or raise "budgetSeconds" (or pass --budget <s>)';
/** The same for a built-in check, which takes no `files` or `changed` and always runs in full. */
const BUILTIN_BUDGET_FIX =
  'raise "budgetSeconds" (or pass --budget <s>); a built-in check always runs in full';

/** The same for a check whose `autofix` ran out of the budget under `--fix`. */
const AUTOFIX_BUDGET_FIX =
  'make the autofix faster or raise "budgetSeconds" (or pass --budget <s>)';

/** What a check needs to run: where, with which environment, until when, and in which registry. */
interface ExecContext {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** `performance.now()` value at which the gate's budget ends. */
  readonly deadline: number;
  readonly budgetSeconds: number;
  /** The groups the gate's signal handler kills; the check's joins it while it runs. */
  readonly groups: ProcessGroups;
}

/** A check after the budget ended: red, never started. */
export function notRun(id: string, budgetSeconds: number): CheckResult {
  const reason = `not run: the gate's budget of ${String(budgetSeconds)} s was spent`;
  return { id, status: "fail", output: "", reason, unfinished: true };
}

/**
 * A check after its own `autofix` ran out of the gate's budget (`gate run --fix`): red, never
 * started, the reason naming the fix that was killed.
 */
export function fixTimedOut(id: string, budgetSeconds: number): CheckResult {
  const reason = `not run: its autofix timed out after the gate's budget of ${String(budgetSeconds)} s`;
  return { id, status: "fail", output: "", reason, fix: AUTOFIX_BUDGET_FIX, unfinished: true };
}

/**
 * The output a red built-in shows: without the lines its `omit` matches (the command's own count
 * or fix line, which the report's `✖`, `fix:` and `gate:` lines say), so each is said once.
 */
function shownOutput(output: string, expect: ResultLine | undefined): string {
  const omit = expect?.omit;
  if (omit === undefined) return output;
  return output
    .split("\n")
    .filter((line) => !omit.test(line.replace(/\r$/, "")))
    .join("\n");
}

/** A shell's own exit codes: 126 not executable, 127 not found, above 128 its command was killed. */
const withoutVerdict = (code: number) =>
  code === 126 || code === 127 || (code > 128 && code <= 192);

/**
 * The result of a check that exited with `code`: green on 0, except a built-in whose output lacks
 * its result line, which is red with the reason naming the line (Stage 0's `bundleCheck`).
 */
function exitResult(check: ExecCheck, output: string, code: number): CheckResult {
  const { id, fix, expect } = check;
  if (code !== 0) {
    const red = { id, status: "fail" as const, output: shownOutput(output, expect), fix };
    return withoutVerdict(code) ? { ...red, unjudged: true } : red;
  }
  if (expect === undefined || expect.line.test(output)) return { id, status: "pass" };
  return { id, status: "fail", output, reason: expect.missing, fix };
}

/**
 * The result of a check that ended as `run` says. A check the budget's kill ended (timed out, no
 * exit code) is red and `unfinished`; one that exited by itself as the budget ran out finished, so
 * its exit code decides as for any other check (the checks after it are still not run). Pure;
 * exported for its tests.
 */
export function shellResult(check: ExecCheck, run: ShellRun, budgetSeconds: number): CheckResult {
  const { id, fix } = check;
  const { output } = run;
  if (run.error !== null) {
    return { id, status: "fail", output, reason: `cannot run: ${run.error}`, fix, unjudged: true };
  }
  if (run.timedOut && run.code === null) {
    const reason = `timed out after the gate's budget of ${String(budgetSeconds)} s`;
    const budgetFix = check.expect === undefined ? BUDGET_FIX : BUILTIN_BUDGET_FIX;
    return { id, status: "fail", output, reason, fix: budgetFix, unfinished: true };
  }
  if (run.overflow) {
    const reason = `stopped: printed more than ${String(MAX_OUTPUT_CHARS / 1024 / 1024)} MiB`;
    return { id, status: "fail", output: "", reason, fix, unjudged: true };
  }
  if (run.code === null) {
    return {
      id,
      status: "fail",
      output,
      reason: `killed by ${String(run.signal)}`,
      fix,
      unjudged: true,
    };
  }
  return exitResult(check, output, run.code);
}

/**
 * The milliseconds from now to `deadline` as `AbortSignal.timeout` takes them: a whole number, at
 * least 0, and at most 2^31 - 1 (about 24.8 days), beyond which its timer fires at once; longer
 * budgets are cut to it.
 */
function msUntil(deadline: number): number {
  return Math.max(0, Math.min(Math.ceil(deadline - performance.now()), 2 ** 31 - 1));
}

/**
 * Runs `command` for `check` until its shell exits or the budget ends (`runShell`, its group in
 * `context.groups`). A check still running at the deadline is killed with its whole process group
 * and red as timed out (`timedOut`). When its shell exits, whatever it left running in the group
 * is killed too and the result is the output read by then. That holds while the shell is the
 * gate's only child: on Linux, another child's exit makes libuv reap every exited child at once,
 * possibly before the shell's last output is read. The gate's signal handlers are not installed
 * here but once around all fixes and checks (`runGate`), so none is removed between two checks.
 */
export async function executeCheck(
  check: ExecCheck,
  command: string,
  context: ExecContext,
): Promise<{ result: CheckResult; timedOut: boolean }> {
  // Not `spawn`'s `signal` option: that kills only the shell, not its group, and reports an
  // `AbortError` as the check's `error`.
  const budget = AbortSignal.timeout(msUntil(context.deadline));
  const env = { ...context.env, ...COLOR_OFF };
  const options = { cwd: context.cwd, env, maxChars: MAX_OUTPUT_CHARS };
  const run = await runShell(command, options, { groups: context.groups, budget });
  return { result: shellResult(check, run, context.budgetSeconds), timedOut: run.timedOut };
}
