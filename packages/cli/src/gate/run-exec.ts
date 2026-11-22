import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { CheckResult } from "./run-report.ts";

/** Added to every check's environment, so tools print plain text (Stage 0's `TOOL_ENV`). */
const COLOR_OFF = { NO_COLOR: "1", FORCE_COLOR: "0" };

/** A check printing more than this is stopped: the report could not hold it anyway. */
const MAX_OUTPUT_CHARS = 256 * 1024 * 1024;

/** The `fix` line of a check that ran out of the gate's budget, instead of its own. */
export const BUDGET_FIX =
  'make the check faster, narrow it with "files" and "changed", or raise "budgetSeconds" (or pass --budget <s>)';

/** What a check needs to run: where, with which environment, and until when. */
export interface ExecContext {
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

/** The result of a check that ended with `code` or `signal` after printing `output`. */
function resultOf(
  check: { id: string; fix?: string | undefined },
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
    return { id, status: "fail", output, reason, fix: BUDGET_FIX };
  }
  if (ending.overflow) {
    const reason = `stopped: printed more than ${String(MAX_OUTPUT_CHARS / 1024 / 1024)} MiB`;
    return { id, status: "fail", output: "", reason, fix };
  }
  if (ending.code === null) {
    return { id, status: "fail", output, reason: `killed by ${String(ending.signal)}`, fix };
  }
  return ending.code === 0 ? { id, status: "pass" } : { id, status: "fail", output, fix };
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

/**
 * Runs `command` for `check` until it ends or the budget does. A check still running at the
 * deadline is killed with its whole process group and red as timed out (`timedOut`); whatever
 * its shell leaves running in the group when it exits is killed too, so no check outlives its
 * result.
 */
export function executeCheck(
  check: { id: string; fix?: string | undefined },
  command: string,
  context: ExecContext,
): Promise<{ result: CheckResult; timedOut: boolean }> {
  return new Promise((resolve) => {
    const ending: Ending = { timedOut: false, overflow: false, spawnError: undefined };
    let output = "";
    const child = start(command, context);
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
    // setTimeout fires at once beyond 2^31 - 1 ms (about 24.8 days); longer budgets are cut to it.
    const delay = Math.min(context.deadline - performance.now(), 2 ** 31 - 1);
    const timer = setTimeout(() => {
      ending.timedOut = true;
      killGroup(child.pid);
    }, delay);
    child.on("error", (error) => (ending.spawnError = error));
    child.on("exit", () => {
      killGroup(child.pid);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const result = resultOf(check, output, { ...ending, code, signal }, context.budgetSeconds);
      resolve({ result, timedOut: ending.timedOut });
    });
  });
}
