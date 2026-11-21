import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GATE_CONFIG_PATH, GateConfigError, parseGateConfig } from "@trellis/core";
import type { GateCheck, GateConfig } from "@trellis/core";
import type { Command } from "commander";
import { renderReport } from "./run-report.ts";
import type { CheckResult } from "./run-report.ts";

/** Added to every check's environment, so tools print plain text (Stage 0's `TOOL_ENV`). */
const COLOR_OFF = { NO_COLOR: "1", FORCE_COLOR: "0" };

/** The gate ran nothing: no config, an invalid one, or an `--only` list naming no known check. */
export class GateRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GateRefusal";
  }
}

export interface GateRunOptions {
  /** Working directory of every check; the config path resolves against it. Default: the cwd. */
  readonly cwd?: string;
  /** Ids of the checks to run, in any order; they still run in file order. Default: all. */
  readonly only?: readonly string[];
  /** Environment of the checks, before colour is turned off. Default: `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
}

function invalidConfig(configPath: string, problems: readonly string[]): GateRefusal {
  return new GateRefusal(
    [`gate config invalid: ${configPath}`, ...problems.map((problem) => `  ${problem}`)].join("\n"),
  );
}

/** Reads and validates the config; refuses a missing, unreadable, non-JSON or invalid file. */
function readConfig(configPath: string, cwd: string): GateConfig {
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(resolve(cwd, configPath), "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new GateRefusal(`gate: no config at ${configPath}; create it or pass --config`);
    }
    throw invalidConfig(configPath, [error instanceof Error ? error.message : String(error)]);
  }
  try {
    return parseGateConfig(input);
  } catch (error) {
    if (!(error instanceof GateConfigError)) throw error;
    throw invalidConfig(configPath, error.issues);
  }
}

/** The checks `only` selects, in file order; refuses an empty list or an unknown id. */
function selectChecks(
  checks: readonly GateCheck[],
  only: readonly string[] | undefined,
): readonly GateCheck[] {
  if (only === undefined) return checks;
  const ids = checks.map((check) => check.id);
  const unknown = only.filter((id) => !ids.includes(id));
  if (only.length === 0 || unknown.length > 0) {
    const named = unknown.length === 0 ? "(none given)" : unknown.join(", ");
    throw new GateRefusal(`unknown check id(s): ${named}; valid: ${ids.join(", ")}`);
  }
  return checks.filter((check) => only.includes(check.id));
}

/**
 * Runs one check with `/bin/sh` in `cwd`, stderr interleaved into stdout. Green on exit 0; a check
 * that cannot start or is killed by a signal is red with the reason appended to its output.
 */
function executeCheck(check: GateCheck, cwd: string, env: NodeJS.ProcessEnv): CheckResult {
  const result = spawnSync("/bin/sh", ["-c", `exec 2>&1\n${check.run}`], {
    cwd,
    env: { ...env, ...COLOR_OFF },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  // @types/node types both as strings, but they are null when the shell could not be spawned.
  const streams: { stdout: string | null; stderr: string | null } = result;
  const output = (streams.stdout ?? "") + (streams.stderr ?? "");
  const sep = output === "" || output.endsWith("\n") ? "" : "\n";
  if (result.error) {
    return { check, green: false, output: `${output}${sep}cannot run: ${result.error.message}` };
  }
  if (result.status === null) {
    return { check, green: false, output: `${output}${sep}killed by ${String(result.signal)}` };
  }
  return { check, green: result.status === 0, output };
}

/**
 * Runs the checks of the gate config at `configPath` and returns the report and the verdict.
 * Throws a `GateRefusal`, before running anything, when the config is missing or invalid or
 * `options.only` names no known check.
 */
export function runGate(
  configPath: string = GATE_CONFIG_PATH,
  options: GateRunOptions = {},
): { report: string; green: boolean } {
  const cwd = options.cwd ?? process.cwd();
  const checks = selectChecks(readConfig(configPath, cwd).checks, options.only);
  const env = options.env ?? process.env;
  const results = checks.map((check) => executeCheck(check, cwd, env));
  return { report: renderReport(results), green: results.every((result) => result.green) };
}

/** `trellis gate run`: prints the report (or the refusal on stderr); returns the exit code. */
function runCommand(config: string, only: string | undefined): number {
  // `--only a,,b`: ids trimmed, empty entries dropped; an empty list is refused by `runGate`.
  const ids = only
    ?.split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  try {
    const { report, green } = runGate(config, ids === undefined ? {} : { only: ids });
    console.log(report);
    return green ? 0 : 1;
  } catch (error) {
    if (!(error instanceof GateRefusal)) throw error;
    console.error(error.message);
    return 1;
  }
}

/** Adds `trellis gate run [--config <path>] [--only a,b]` to the `gate` command. */
export function addRunCommand(gate: Command): void {
  gate
    .command("run")
    .description("run the checks of the gate config in file order; exit 1 when one is red")
    .option("--config <path>", "gate config", GATE_CONFIG_PATH)
    .option("--only <ids>", "comma-separated ids of the checks to run")
    .action(({ config, only }: { config: string; only?: string | undefined }) => {
      process.exitCode = runCommand(config, only);
    });
}
