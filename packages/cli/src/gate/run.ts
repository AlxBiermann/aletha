import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEFAULT_BASE,
  DEFAULT_BUDGET_SECONDS,
  GATE_CONFIG_PATH,
  GATE_PHASES,
  GateConfigError,
  checkPhase,
  isGatePhase,
  parseGateConfig,
  planCheck,
} from "@trellis/core";
import type { GateCheck, GateConfig, GatePhase, PlanContext } from "@trellis/core";
import type { Command } from "commander";
import { listChangedFiles } from "./run-changed.ts";
import { executeCheck, notRun } from "./run-exec.ts";
import { renderReport } from "./run-report.ts";
import type { CheckResult } from "./run-report.ts";

/**
 * The gate ran nothing: no config, an invalid one, an `--only` list naming no known check, an
 * unknown `--phase` or one that selects no check, a bad `--budget`, a `--changed` run whose
 * changed files cannot be listed, or a built-in check without a known CLI entry script.
 */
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
  /**
   * Run only the checks of this phase (`checkPhase`), intersected with `only`, still in file
   * order. Default: every check, both phases.
   */
  readonly phase?: GatePhase;
  /** Environment of the checks and of git, before colour is turned off. Default: `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Run each check on the files changed since the merge base with `base` (`--changed`). */
  readonly changed?: boolean;
  /**
   * The ref `changed` measures from, also the base of every `trellis/map-drift` check (over its
   * own `base`); only with `changed`. Default: `refs/remotes/origin/main`.
   */
  readonly base?: string;
  /** Seconds the whole run may take; overrides the config's `budgetSeconds` (default 120). */
  readonly budgetSeconds?: number;
  /**
   * The CLI script built-in checks (`use`) run with `process.execPath`, never a `trellis` on
   * `PATH`; a relative path resolves against the process's working directory, not `cwd`.
   * Default: the running entry script, `process.argv[1]`.
   */
  readonly cliEntry?: string;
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

/** The checks `only` names, in file order; refuses an empty list or an unknown id. */
function onlyChecks(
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
 * The checks `only` and `phase` select, in file order. Refuses, as Stage 0's `selectChecks` does,
 * a phase that selects none, naming each `--only` id as given (else each check) with its phase.
 */
function selectChecks(
  checks: readonly GateCheck[],
  only: readonly string[] | undefined,
  phase: GatePhase | undefined,
): readonly GateCheck[] {
  const named = onlyChecks(checks, only);
  if (phase === undefined) return named;
  const selected = named.filter((check) => checkPhase(check) === phase);
  if (selected.length > 0) return selected;
  const phases = new Map(named.map((check) => [check.id, checkPhase(check)]));
  // `onlyChecks` refused an unknown id, so every id has a phase.
  const listed = (only ?? [...phases.keys()]).map((id) => `${id} is ${String(phases.get(id))}`);
  const withOnly = only === undefined ? "" : " with --only";
  throw new GateRefusal(`--phase ${phase}${withOnly} selects no check (${listed.join(", ")})`);
}

function budgetRefusal(shown: string): GateRefusal {
  return new GateRefusal(
    `gate: --budget must be a whole number of seconds, at least 1, not ${shown}`,
  );
}

/** The run's budget: `--budget`, else the config's, else 120 s; refuses anything but a whole positive number. */
function budgetOf(config: GateConfig, override: number | undefined): number {
  if (override === undefined) return config.budgetSeconds ?? DEFAULT_BUDGET_SECONDS;
  if (Number.isSafeInteger(override) && override > 0) return override;
  throw budgetRefusal(String(override));
}

/** The changed files of a `--changed` run (`undefined` without it); refuses when git cannot list them. */
function changedFilesOf(options: GateRunOptions, cwd: string, env: NodeJS.ProcessEnv) {
  if (options.changed !== true) {
    if (options.base !== undefined) throw new GateRefusal("gate: --base needs --changed");
    return undefined;
  }
  const listed = listChangedFiles(cwd, options.base ?? DEFAULT_BASE, env);
  if ("refusal" in listed) throw new GateRefusal(listed.refusal);
  return listed.files;
}

/**
 * The command line that starts the running CLI for built-in checks; refuses when a selected check
 * is a built-in and no entry script is known (a runner started by `node -e`).
 */
function cliOf(checks: readonly GateCheck[], entry: string | undefined): readonly string[] {
  // Resolved against the caller's working directory, not the checks' `cwd`.
  if (entry !== undefined) return [process.execPath, resolve(entry)];
  const builtin = checks.find((check) => "use" in check);
  if (builtin === undefined) return [];
  throw new GateRefusal(
    `gate: check ${builtin.id} runs the trellis CLI, but no entry script is known; pass cliEntry`,
  );
}

/**
 * Runs the checks one after another within `budgetSeconds`, which starts with the first check.
 * Once a check times out or the budget is spent, every later check is red as not run.
 */
async function runChecks(
  checks: readonly GateCheck[],
  plan: PlanContext,
  context: { cwd: string; env: NodeJS.ProcessEnv; budgetSeconds: number },
): Promise<CheckResult[]> {
  const deadline = performance.now() + context.budgetSeconds * 1000;
  const results: CheckResult[] = [];
  let spent = false;
  for (const check of checks) {
    spent ||= performance.now() >= deadline;
    const planned = planCheck(check, plan);
    if (spent) results.push(notRun(check.id, context.budgetSeconds));
    else if ("skip" in planned)
      results.push({ id: check.id, status: "skip", reason: planned.skip });
    else {
      const { command, fix = check.fix, expect } = planned;
      const run = await executeCheck({ id: check.id, fix, expect }, command, {
        ...context,
        deadline,
      });
      spent = run.timedOut;
      results.push(run.result);
    }
  }
  return results;
}

/**
 * Runs the checks of the gate config at `configPath` and returns the report and the verdict.
 * Rejects with a `GateRefusal`, before running anything, when the config is missing or invalid,
 * `options.only` names no known check, `options.phase` selects no check, the budget is not a
 * positive whole number, `base` comes without `changed`, the changed files of a `changed` run
 * cannot be listed, or a selected built-in check has no CLI entry script to run.
 */
export async function runGate(
  configPath: string = GATE_CONFIG_PATH,
  options: GateRunOptions = {},
): Promise<{ report: string; green: boolean }> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const config = readConfig(configPath, cwd);
  const checks = selectChecks(config.checks, options.only, options.phase);
  const budgetSeconds = budgetOf(config, options.budgetSeconds);
  const changedFiles = changedFilesOf(options, cwd, env);
  const cli = cliOf(checks, options.cliEntry ?? process.argv[1]);
  const plan = { changedFiles, cli, base: options.base };
  const results = await runChecks(checks, plan, { cwd, env, budgetSeconds });
  return {
    report: renderReport(results),
    green: results.every((result) => result.status !== "fail"),
  };
}

interface RunFlags {
  readonly config: string;
  readonly only?: string | undefined;
  readonly phase?: string | undefined;
  readonly changed?: true | undefined;
  readonly base?: string | undefined;
  readonly budget?: string | undefined;
}

/** `--budget` as seconds; refuses, quoting the flag as given, anything but digits for 1 or more. */
function budgetFlag(budget: string): number {
  const seconds = Number(budget);
  if (/^[0-9]+$/.test(budget) && Number.isSafeInteger(seconds) && seconds > 0) return seconds;
  throw budgetRefusal(JSON.stringify(budget));
}

/** `--phase` as a phase; refuses any other value, naming it and the valid ones (Stage 0's words). */
function phaseFlag(phase: string): GatePhase {
  if (isGatePhase(phase)) return phase;
  throw new GateRefusal(`unknown phase "${phase}"; valid: ${GATE_PHASES.join(", ")}`);
}

/** The `runGate` options of the command line flags. */
function optionsOf({ only, phase, changed, base, budget }: RunFlags): GateRunOptions {
  // `--only a,,b`: ids trimmed, empty entries dropped; an empty list is refused by `runGate`.
  const ids = only
    ?.split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  return {
    ...(ids === undefined ? {} : { only: ids }),
    ...(phase === undefined ? {} : { phase: phaseFlag(phase) }),
    ...(changed === undefined ? {} : { changed: true }),
    ...(base === undefined ? {} : { base }),
    ...(budget === undefined ? {} : { budgetSeconds: budgetFlag(budget) }),
  };
}

/** `trellis gate run`: prints the report (or the refusal on stderr); returns the exit code. */
async function runCommand(flags: RunFlags): Promise<number> {
  try {
    const { report, green } = await runGate(flags.config, optionsOf(flags));
    console.log(report);
    return green ? 0 : 1;
  } catch (error) {
    if (!(error instanceof GateRefusal)) throw error;
    console.error(error.message);
    return 1;
  }
}

/**
 * Adds `trellis gate run [--config <path>] [--only a,b] [--phase static|exec]
 * [--changed [--base <ref>]] [--budget <s>]`.
 */
export function addRunCommand(gate: Command): void {
  gate
    .command("run")
    .description("run the checks of the gate config in file order; exit 1 when one is red")
    .option("--config <path>", "gate config", GATE_CONFIG_PATH)
    .option("--only <ids>", "comma-separated ids of the checks to run")
    .option(
      "--phase <phase>",
      `run only the checks of one phase: ${GATE_PHASES.join(" or ")} (a check without phase is exec)`,
    )
    .option("--changed", "run checks with files on the changed files only; skip those with none")
    .option(
      "--base <ref>",
      `the ref --changed measures from, also for trellis/map-drift checks (default: ${DEFAULT_BASE})`,
    )
    .option("--budget <seconds>", "seconds the whole run may take (default: budgetSeconds or 120)")
    .action(async (flags: RunFlags) => {
      process.exitCode = await runCommand(flags);
    });
}
