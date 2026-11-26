import { constants } from "node:os";
import { MAX_OUTPUT_MIB } from "./propose-run.ts";
import type { RunResult } from "./propose-run.ts";

/** Lines of a refused run's output that `propose` prints. */
export const TAIL_LINES = 40;

/** One side of the proof: the copy of the cited commit or of the working tree. */
export interface Side {
  /** `at <commit>` or `on the working tree`, as the output lines say it. */
  readonly where: string;
  /** The check must exit non-zero here (the cited commit) or 0 (the working tree). */
  readonly mustFail: boolean;
  /**
   * Temp paths and what output shows instead, longest first: the copy's real and given path as
   * `<copy>`, then the directory of both copies as `<copy>/..`.
   */
  readonly masks: readonly (readonly [path: string, shown: string])[];
}

/** One command run in a side's copy. */
export interface Run {
  /** `setup` or `the check`. */
  readonly name: string;
  readonly command: string;
  readonly result: RunResult;
}

/** Why a run refuses the proposal, and what to do about it. */
export interface Problem {
  readonly message: string;
  readonly fix: string;
}

const START_FIX =
  "fix: a script the check runs belongs in check.files, a tool it needs comes from check.setup or PATH; exit 126 or 127 is never the failure a check looks for";
const SETUP_FIX =
  "fix: setup runs in a copy without .git or node_modules and must install what the check needs there (this repository: pnpm install --frozen-lockfile --offline --ignore-scripts --trust-lockfile)";
const FAIL_FIX =
  "fix: the check must find the mistake at the commit it cites: correct the check, name the files it needs in check.files, or cite a commit with the mistake; an occurrence the check cannot find may belong to another class";
const PASS_FIX =
  "fix: the check must pass on what this branch ships: correct the check, or remove the mistake it still finds from the working tree";
const KILLED_FIX =
  "fix: a process killed by a signal found no mistake (a crash, or a kill from outside); make the command exit with its own code, or run propose again";

/**
 * The signal that ended a run, or null: the shell's own (`code` null), or one that killed the
 * command the shell waited for, which the shell reports as exit 128 + its number. An exit above
 * 128 that names no signal is the command's own code.
 */
function killedBy(result: RunResult): string | null {
  if (result.code === null) return String(result.signal);
  const number = result.code - 128;
  const name = Object.entries(constants.signals).find(([, value]) => value === number)?.[0];
  return name === undefined ? null : `${name} (exit ${String(result.code)})`;
}

/** How a run ended, as its transcript's last line says it. */
export function endingText(result: RunResult, timeoutSeconds: number): string {
  if (result.spawnError !== undefined) return `cannot run: ${result.spawnError.message}`;
  if (result.timedOut) return `timed out after ${String(timeoutSeconds)} s`;
  if (result.overflow) return `stopped: printed more than ${String(MAX_OUTPUT_MIB)} MiB`;
  if (result.code === null) return `killed by ${String(result.signal)}`;
  return `exit ${String(result.code)}`;
}

/** The problem of a run that did not end with an exit code a check can mean, or null. */
function endingProblem(run: Run, side: Side, timeoutSeconds: number): Problem | null {
  const { name, result } = run;
  const at = side.where;
  if (result.spawnError !== undefined) {
    const message = `${name} cannot run ${at}: ${result.spawnError.message}`;
    return { message, fix: "fix: /bin/sh must start; run propose again" };
  }
  if (result.timedOut) {
    const message = `${name} timed out after ${String(timeoutSeconds)} s ${at}`;
    return { message, fix: `fix: make ${name} faster, or allow more with --timeout <seconds>` };
  }
  if (result.overflow) {
    const message = `${name} printed more than ${String(MAX_OUTPUT_MIB)} MiB ${at} and was stopped`;
    return { message, fix: `fix: make ${name} print less` };
  }
  const killed = killedBy(result);
  if (killed !== null) {
    const message = `${name} was killed by ${killed} ${at}`;
    return { message, fix: KILLED_FIX };
  }
  if (result.code === 126 || result.code === 127) {
    const why = result.code === 127 ? "command not found" : "not executable";
    const message = `${name} cannot start ${at}: exit ${String(result.code)} (${why})`;
    return { message, fix: START_FIX };
  }
  return null;
}

/** Why `run` of the setup refuses the proposal, or null when it exited 0. */
export function setupProblem(run: Run, side: Side, timeoutSeconds: number): Problem | null {
  const ending = endingProblem(run, side, timeoutSeconds);
  if (ending !== null || run.result.code === 0) return ending;
  return { message: `setup exits ${String(run.result.code)} ${side.where}`, fix: SETUP_FIX };
}

/** Why `run` of the check refuses the proposal on `side`, or null when it holds there. */
export function checkProblem(run: Run, side: Side, timeoutSeconds: number): Problem | null {
  const ending = endingProblem(run, side, timeoutSeconds);
  if (ending !== null) return ending;
  const code = String(run.result.code);
  if (side.mustFail && run.result.code === 0) {
    return {
      message: `the check exits 0 ${side.where}; it must fail at the cited failure`,
      fix: FAIL_FIX,
    };
  }
  if (!side.mustFail && run.result.code !== 0) {
    return { message: `the check exits ${code} ${side.where}; it must pass there`, fix: PASS_FIX };
  }
  return null;
}

/** `output` with each temp path of `side.masks` shown as its stand-in. */
export function masked(output: string, side: Side): string {
  return side.masks.reduce((text, [path, shown]) => text.replaceAll(path, shown), output);
}

/** The lines of `output` without the newline that ends the last one. */
function linesOf(output: string): string[] {
  return output === "" ? [] : output.replace(/\n$/, "").split("\n");
}

/** The heading and the last `TAIL_LINES` lines of `run`'s output, indented, paths masked. */
export function tail(run: Run, side: Side): string[] {
  if (run.result.overflow) {
    return [`output of ${run.name} ${side.where} dropped: more than ${String(MAX_OUTPUT_MIB)} MiB`];
  }
  const lines = linesOf(masked(run.result.output, side));
  if (lines.length === 0) return [`${run.name} printed nothing ${side.where}`];
  const shown = lines.slice(-TAIL_LINES);
  const count =
    shown.length === lines.length
      ? ""
      : ` (last ${String(TAIL_LINES)} of ${String(lines.length)} lines)`;
  return [
    `output of ${run.name} ${side.where}${count}, the copy's path shown as <copy>:`,
    ...shown.map((line) => `  ${line}`),
  ];
}

/** The transcript of a side's runs: each command, its output (paths masked) and how it ended. */
export function transcript(runs: readonly Run[], side: Side, timeoutSeconds: number): string {
  return runs
    .map((run) => {
      const output = linesOf(masked(run.result.output, side));
      return [`$ ${run.command}`, ...output, endingText(run.result, timeoutSeconds), ""].join("\n");
    })
    .join("\n");
}
