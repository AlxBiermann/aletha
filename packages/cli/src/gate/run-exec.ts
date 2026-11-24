import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { ResultLine } from "@trellis/core";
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

/** What a check needs to run: where, with which environment, and until when. */
interface ExecContext {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** `performance.now()` value at which the gate's budget ends. */
  readonly deadline: number;
  readonly budgetSeconds: number;
}

/** A check after the budget ended: red, never started. */
export function notRun(id: string, budgetSeconds: number): CheckResult {
  const reason = `not run: the gate's budget of ${String(budgetSeconds)} s was spent`;
  return { id, status: "fail", output: "", reason };
}

/**
 * A check after its own `autofix` ran out of the gate's budget (`gate run --fix`): red, never
 * started, the reason naming the fix that was killed.
 */
export function fixTimedOut(id: string, budgetSeconds: number): CheckResult {
  const reason = `not run: its autofix timed out after the gate's budget of ${String(budgetSeconds)} s`;
  return { id, status: "fail", output: "", reason, fix: AUTOFIX_BUDGET_FIX };
}

/**
 * Kills the process group `pid` leads. A group that is gone (`ESRCH`) or holds only zombies
 * (`EPERM` on macOS) needs nothing more.
 */
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ESRCH" && code !== "EPERM") throw error;
  }
}

/** Why a check ended, as the runner saw it. */
interface Ending {
  timedOut: boolean;
  overflow: boolean;
  spawnError: Error | undefined;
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

/**
 * The result of a check that exited with `code`: green on 0, except a built-in whose output lacks
 * its result line, which is red with the reason naming the line (Stage 0's `bundleCheck`).
 */
function exitResult(check: ExecCheck, output: string, code: number): CheckResult {
  const { id, fix, expect } = check;
  if (code !== 0) return { id, status: "fail", output: shownOutput(output, expect), fix };
  if (expect === undefined || expect.line.test(output)) return { id, status: "pass" };
  return { id, status: "fail", output, reason: expect.missing, fix };
}

/** The result of a check that ended with `code` or `signal` after printing `output`. */
function resultOf(
  check: ExecCheck,
  output: string,
  ending: Ending & { code: number | null; signal: NodeJS.Signals | null },
  budgetSeconds: number,
): CheckResult {
  const { id, fix } = check;
  if (ending.spawnError !== undefined) {
    return { id, status: "fail", output, reason: `cannot run: ${ending.spawnError.message}`, fix };
  }
  if (ending.timedOut) {
    const reason = `timed out after the gate's budget of ${String(budgetSeconds)} s`;
    const budgetFix = check.expect === undefined ? BUDGET_FIX : BUILTIN_BUDGET_FIX;
    return { id, status: "fail", output, reason, fix: budgetFix };
  }
  if (ending.overflow) {
    const reason = `stopped: printed more than ${String(MAX_OUTPUT_CHARS / 1024 / 1024)} MiB`;
    return { id, status: "fail", output: "", reason, fix };
  }
  if (ending.code === null) {
    return { id, status: "fail", output, reason: `killed by ${String(ending.signal)}`, fix };
  }
  return exitResult(check, output, ending.code);
}

/** Starts `command` with `/bin/sh` as the leader of a new process group, stderr into stdout. */
function start(command: string, context: ExecContext): ChildProcess {
  return spawn("/bin/sh", ["-c", `exec 2>&1\n${command}`], {
    cwd: context.cwd,
    env: { ...context.env, ...COLOR_OFF },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Signals that end the gate; the running check, in its own process group, gets killed first. */
const FORWARDED: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * While a check runs, a SIGINT, SIGTERM or SIGHUP to the gate (Ctrl-C, a hook runner's timeout)
 * no longer reaches the check, whose process group is its own: the handler kills that group, then
 * raises the signal again so the gate ends as it would have. Installed before the check is
 * spawned, with `group.pid` set right after: a signal arriving between the two would otherwise end
 * the gate by the default action and leave the check running. A handler runs only from the event
 * loop, so never before `group.pid` is set. Returns the handlers' remover.
 */
function killOnSignal(group: { readonly pid: number | undefined }): () => void {
  function remove(): void {
    for (const signal of FORWARDED) process.removeListener(signal, handler);
  }
  function handler(signal: NodeJS.Signals): void {
    remove();
    killGroup(group.pid);
    process.kill(process.pid, signal);
  }
  for (const signal of FORWARDED) process.on(signal, handler);
  return remove;
}

/**
 * Starts `command` with the signal handlers already in place (`killOnSignal`); a spawn that throws
 * (Node throws for errors such as `E2BIG`) removes them again.
 */
function startForwarded(
  command: string,
  context: ExecContext,
): { child: ChildProcess; stopForwarding: () => void } {
  const group: { pid: number | undefined } = { pid: undefined };
  const stopForwarding = killOnSignal(group);
  try {
    const child = start(command, context);
    group.pid = child.pid;
    return { child, stopForwarding };
  } catch (error) {
    stopForwarding();
    throw error;
  }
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
 * Runs `command` for `check` until its shell exits or the budget ends. A check still running at the
 * deadline is killed with its whole process group and red as timed out (`timedOut`). When its
 * shell exits, whatever it left running in the group is killed too and the result is the output
 * read by then: everything the shell and the commands it waited for printed is in the pipes before
 * the exit, and libuv reads ready pipes before it reports an exit seen in the same poll. That holds
 * while the shell is the gate's only child: on Linux, another child's exit makes libuv reap every
 * exited child at once, possibly before the shell's last output is read. A process that left the
 * group and still holds the output pipes is not waited for.
 */
export function executeCheck(
  check: ExecCheck,
  command: string,
  context: ExecContext,
): Promise<{ result: CheckResult; timedOut: boolean }> {
  return new Promise((resolve) => {
    const ending: Ending = { timedOut: false, overflow: false, spawnError: undefined };
    let output = "";
    const { child, stopForwarding } = startForwarded(command, context);
    const collect = (chunk: string): void => {
      if (ending.overflow) return;
      output += chunk;
      if (output.length <= MAX_OUTPUT_CHARS) return;
      ending.overflow = true;
      output = "";
      killGroup(child.pid);
    };
    child.stdout?.setEncoding("utf8").on("data", collect);
    child.stderr?.setEncoding("utf8").on("data", collect);
    // Not `spawn`'s `signal` option: that kills only the shell, not its group, and reports an
    // `AbortError` as the check's `error`.
    const budget = AbortSignal.timeout(msUntil(context.deadline));
    const timeOut = (): void => {
      ending.timedOut = true;
      killGroup(child.pid);
    };
    budget.addEventListener("abort", timeOut, { once: true });
    let settled = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      budget.removeEventListener("abort", timeOut);
      stopForwarding();
      child.stdout?.destroy();
      child.stderr?.destroy();
      const result = resultOf(check, output, { ...ending, code, signal }, context.budgetSeconds);
      resolve({ result, timedOut: ending.timedOut });
    };
    child.on("error", (error) => (ending.spawnError = error));
    child.on("exit", (code, signal) => {
      killGroup(child.pid);
      finish(code, signal);
    });
    // A shell that cannot be spawned emits `error` and `close`, never `exit`.
    child.on("close", finish);
  });
}
