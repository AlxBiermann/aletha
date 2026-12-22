import { VERIFY_DOCTOR_STEP } from "@aletha/core";
import type { Command } from "commander";
import packageJson from "../../package.json" with { type: "json" };
import { applyRecord, recordHashes } from "./record.ts";
import type { RecordRequest } from "./record.ts";
import type { Clock } from "./process.ts";
import { printVerdict, runVerify } from "./run.ts";
import type { VerifyRunResult } from "./run.ts";
import { resolveTarget } from "./target.ts";
import type { TargetOptions, VerifyTarget } from "./target.ts";

/**
 * Seconds a whole run may take, launch included, before its processes are killed (#369), unless
 * `--timeout` says otherwise. `doctor` has the PRD's budget (#1207); a drive's own doctor step
 * counts into the drive's.
 */
const DEFAULT_TIMEOUT = { doctor: "30", drive: "300" };

/** The target of `aletha verify <name>`, or null after printing the one-line refusal. */
export function target(name: string, options: TargetOptions): VerifyTarget | null {
  const resolved = resolveTarget(options);
  if (resolved.ok) return resolved.value;
  console.error(`verify ${name}: ${resolved.refusal}`);
  return null;
}

/** Options of `doctor` and `drive`; `record` is `drive`'s alone. */
export interface RunOptions extends TargetOptions {
  timeout: string;
  record?: boolean;
}

/** Adds `--timeout <seconds>` to `doctor` or `drive`, with the default of that command. */
export function timeoutOption(command: Command): Command {
  const drive = command.name() === "drive";
  return command.option(
    "--timeout <seconds>",
    "seconds the whole run may take; then its processes are killed and it fails",
    drive ? DEFAULT_TIMEOUT.drive : DEFAULT_TIMEOUT.doctor,
  );
}

/** How a run ended: the exit code, and whether that says anything about the app. */
interface Ran {
  readonly code: number;
  /** False for a refusal, a failed doctor, and a run that was killed or cut off. */
  readonly judged: boolean;
}

const REFUSED: Ran = { code: 1, judged: false };

function refuse(name: string, why: string): Ran {
  console.error(`verify ${name}: ${why}`);
  return REFUSED;
}

/** Whether the app was driven at all: doctor passed and nothing killed the run. */
function wasJudged({ verdict, killed }: VerifyRunResult): boolean {
  return !killed && !verdict.failures.some(({ step }) => step === VERIFY_DOCTOR_STEP);
}

/**
 * Runs doctor (`feature` null) or a drive of `feature` and prints the report. The run's processes
 * and `ctx.aletha` start the CLI running now again. `clock`: what the budget is measured with, the
 * system's unless a test passes one.
 */
async function runAndPrint(
  name: string,
  feature: string | null,
  options: RunOptions,
  clock?: Clock,
): Promise<Ran> {
  const script = process.argv[1];
  if (script === undefined) {
    return refuse(name, "cannot tell the CLI's entry script, so cannot start the run");
  }
  if (!/^[1-9]\d{0,5}$/.test(options.timeout)) {
    return refuse(name, `--timeout takes whole seconds above 0, got "${options.timeout}"`);
  }
  const found = target(name, options);
  if (found === null) return REFUSED;
  const ids = found.lint.features.map(({ id }) => id).sort();
  if (feature !== null && !ids.includes(feature)) {
    return refuse(name, `unknown feature "${feature}"; features: ${ids.join(", ")}`);
  }
  const cli = { node: process.execPath, script };
  const request = recordRequest(found, feature, options);
  const timeoutSeconds = Number(options.timeout);
  const result = await runVerify(found, {
    feature,
    timeoutSeconds,
    cli,
    ...(clock === undefined ? {} : { clock }),
  });
  const verdict = request === null ? result.verdict : applyRecord(result.verdict, request);
  const code = printVerdict({ ...result, verdict }, ids.length);
  return { code, judged: wasJudged(result) };
}

/** `runAndPrint` for `aletha verify doctor` and `drive`: the exit code. */
export async function verifyRun(
  name: string,
  feature: string | null,
  options: RunOptions,
  clock?: Clock,
): Promise<number> {
  return (await runAndPrint(name, feature, options, clock)).code;
}

/** Drives `feature` of the skill at `root` once; `unmeasured` when that says nothing about the app. */
export async function driveOnce(
  root: string,
  feature: string,
  seconds: number,
): Promise<"pass" | "fail" | "unmeasured"> {
  const { code, judged } = await runAndPrint("drive", feature, { root, timeout: String(seconds) });
  if (code === 0) return "pass";
  return judged ? "fail" : "unmeasured";
}

/**
 * What `drive --record` writes from, or null without `--record`. The hashes are taken before the
 * run, so a record names the files as they were run; the date is the UTC day.
 */
function recordRequest(
  found: VerifyTarget,
  feature: string | null,
  options: RunOptions,
): RecordRequest | null {
  if (feature === null || options.record !== true) return null;
  const date = new Date().toISOString().slice(0, 10);
  const before = recordHashes(found.skill, feature);
  return { skill: found.skill, feature, before, date, version: packageJson.version };
}
