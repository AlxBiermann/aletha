import type { Command } from "commander";
import packageJson from "../../package.json" with { type: "json" };
import { applyRecord, recordHashes } from "./record.ts";
import type { RecordRequest } from "./record.ts";
import { printVerdict, runVerify } from "./run.ts";
import { resolveTarget } from "./target.ts";
import type { TargetOptions, VerifyTarget } from "./target.ts";

/** Seconds a whole run may take, launch included, before its processes are killed (#369). */
const DEFAULT_TIMEOUT = "300";

/** The target of `trellis verify <name>`, or null after printing the one-line refusal. */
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

/** Adds `--timeout <seconds>` to `doctor` and `drive`. */
export function timeoutOption(command: Command): Command {
  return command.option(
    "--timeout <seconds>",
    "seconds the whole run may take; then its processes are killed and it fails",
    DEFAULT_TIMEOUT,
  );
}

/**
 * Runs doctor (`feature` null) or a drive of `feature` and prints the report; returns the exit
 * code. The run's processes and `ctx.trellis` start the CLI running now again.
 */
export async function verifyRun(
  name: string,
  feature: string | null,
  options: RunOptions,
): Promise<number> {
  const script = process.argv[1];
  if (script === undefined) {
    console.error(`verify ${name}: cannot tell the CLI's entry script, so cannot start the run`);
    return 1;
  }
  if (!/^[1-9]\d{0,5}$/.test(options.timeout)) {
    console.error(
      `verify ${name}: --timeout takes whole seconds above 0, got "${options.timeout}"`,
    );
    return 1;
  }
  const found = target(name, options);
  if (found === null) return 1;
  const ids = found.lint.features.map(({ id }) => id).sort();
  if (feature !== null && !ids.includes(feature)) {
    console.error(`verify ${name}: unknown feature "${feature}"; features: ${ids.join(", ")}`);
    return 1;
  }
  const cli = { node: process.execPath, script };
  const request = recordRequest(found, feature, options);
  const result = await runVerify(found, { feature, timeoutSeconds: Number(options.timeout), cli });
  const verdict = request === null ? result.verdict : applyRecord(result.verdict, request);
  return printVerdict({ ...result, verdict }, ids.length);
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
