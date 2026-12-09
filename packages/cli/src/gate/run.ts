import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_BASE,
  DEFAULT_BUDGET_SECONDS,
  GATE_CONFIG_PATH,
  GATE_GROUPS,
  GATE_PHASES,
  checkPhase,
  isGatePhase,
  planCheck,
} from "@aletha/core";
import type { GateCheck, GateConfig, GatePhase, PlanContext } from "@aletha/core";
import type { Command } from "commander";
import { LocalError, stateRoot, workTreeTop } from "../local/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";
import { ProcessGroups, forwardSignals } from "../process/index.ts";
import { listChangedFiles } from "./run-changed.ts";
import { GateRefusal, readGateConfigFile } from "./run-config.ts";
import { editChecks, editedFiles, refuseEdited } from "./run-edited.ts";
import { executeCheck, fixTimedOut, notRun } from "./run-exec.ts";
import { recordedRun } from "./run-record.ts";
import { renderReport } from "./run-report.ts";
import type { TimedResult } from "./run-report.ts";
import { judgedHead, openResults, writeResults } from "./run-result.ts";

export interface GateRunOptions {
  /**
   * The caller's working directory, the judge: the config path resolves against it, and without
   * `root` every check runs in it. In local mode (no config path, no `root`, and the state root of
   * the work tree around it is its local folder) the local folder judges and the work tree's top
   * level is judged instead. Default: the process's working directory.
   */
  readonly cwd?: string;
  /**
   * The tree the gate judges (`--root`): every check's working directory, the repository of
   * `changed`, and so what the built-ins read. Relative to `cwd`; never the source of the config.
   * Default: `cwd`, in local mode the work tree's top level.
   */
  readonly root?: string;
  /** Ids of the checks to run, in any order; they still run in file order. Default: all. */
  readonly only?: readonly string[];
  /**
   * Run only the checks of this phase (`checkPhase`), intersected with `only`, still in file
   * order. Default: every check, both phases.
   */
  readonly phase?: GatePhase;
  /**
   * Environment of the checks and of git, before colour is turned off and `ALETHA_GATE_ROOT` and
   * `ALETHA_GATE_JUDGE` are set for the checks. Default: `process.env`.
   */
  readonly env?: NodeJS.ProcessEnv;
  /** Run each check on the files changed since the merge base with `base` (`--changed`). */
  readonly changed?: boolean;
  /**
   * The ref `changed` measures from, also the base of every `aletha/map-drift` check (over its
   * own `base`); only with `changed`. Default: `base` of the judge's `.aletha/policy.json` when
   * that file is there and names one, else `refs/remotes/origin/main`.
   */
  readonly base?: string;
  /** Seconds the whole run may take; overrides the config's `budgetSeconds` (default 120). */
  readonly budgetSeconds?: number;
  /**
   * The CLI script built-in checks (`use`) run with `process.execPath`, never an `aletha` on
   * `PATH`; a relative path resolves against the process's working directory, not `cwd`.
   * Default: the running entry script, `process.argv[1]`.
   */
  readonly cliEntry?: string;
  /**
   * Each check's status line ends with its seconds, ` (12.3 s)`, as Stage 0's `--durations`
   * prints it (`--durations`); a skipped check and one not run show `(0.0 s)`. Default: off, the
   * report byte for byte Stage 0's without the flag.
   */
  readonly durations?: boolean;
  /**
   * Before the checks, run the `autofix` command of every selected check that has one (`--only`,
   * `--phase`; also of a check `--changed` then skips), in file order, in the judged tree with the
   * checks' environment, its exit code and output ignored: a fix that fails shows as the red check
   * after it. The budget starts with the first fix. Refused with `root`. Default: off, no fix runs.
   */
  readonly fix?: boolean;
  /**
   * The monotonic clock, in milliseconds, a check's seconds are measured with, read as the check
   * starts and as it ends; replaceable for tests. The budget's deadline does not use it.
   * Default: `performance.now`.
   */
  readonly clock?: () => number;
  /**
   * Write the run's machine-readable result to this file (`--results`), relative to `cwd`, never
   * to `root`: an existing file is removed before anything else, so a refused run leaves none, and
   * the file is written after the checks, green or red (`run-result.ts`). Default: no file.
   */
  readonly results?: string;
  /**
   * Paths an agent just edited (`--edited`), relative to `cwd` or absolute: only the checks with an
   * `edit` command run, over the edited regular files inside the judged tree that their `files`
   * globs match (`planCheck`). Refused with `changed`, `fix` and `phase`. Default: no edit run.
   */
  readonly edited?: readonly string[];
}

/** True when `path` is a directory; false when it is missing, something else, or unreadable. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The absolute path of the judged tree: `root` resolved against `judge`, else `judge`. Refuses an
 * empty `root` and one that is no directory, quoting it as given.
 */
function judgedTree(root: string | undefined, judge: string): string {
  if (root === undefined) return judge;
  if (root === "") throw new GateRefusal("gate: --root needs a directory");
  const tree = resolve(judge, root);
  if (!isDirectory(tree)) throw new GateRefusal(`gate: --root ${root} is not a directory`);
  return tree;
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

/**
 * Whether the run needs the judge's policy `base`: no `--base`, and `--changed` or a selected
 * `aletha/map-drift` check without its own `base`.
 */
function needsPolicyBase(options: GateRunOptions, checks: readonly GateCheck[]): boolean {
  if (options.base !== undefined) return false;
  if (options.changed === true) return true;
  return checks.some(
    (check) => "use" in check && check.use === "aletha/map-drift" && check.base === undefined,
  );
}

/**
 * `base` of the judge's `.aletha/policy.json`; undefined when that file is not there or names
 * none. A file that is there and cannot be read or validated is refused with each problem.
 */
function policyBase(judge: string): string | undefined {
  const path = join(judge, DEFAULT_POLICY_PATH);
  if (!existsSync(path)) return undefined;
  const read = readPolicyFile(path);
  if ("policy" in read) return read.policy.base;
  throw new GateRefusal(
    [
      `gate: the default base comes from ${DEFAULT_POLICY_PATH}, which cannot be used:`,
      ...read.problems.map((problem) => `  ${problem}`),
      "fix the policy (aletha policy check) or pass --base <ref>",
    ].join("\n"),
  );
}

/**
 * The changed files of a `--changed` run (`undefined` without it), listed by git in the judged
 * `tree` since the merge base with `--base`, else `defaultBase` (the judge's policy), else
 * `DEFAULT_BASE`; refuses when git cannot list them, naming `--root` when one was given.
 */
function changedFilesOf(
  options: GateRunOptions,
  tree: string,
  env: NodeJS.ProcessEnv,
  defaultBase: string | undefined,
) {
  if (options.changed !== true) {
    if (options.base !== undefined) throw new GateRefusal("gate: --base needs --changed");
    return undefined;
  }
  const base = options.base ?? defaultBase ?? DEFAULT_BASE;
  const listed = listChangedFiles(tree, base, env, options.root);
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
    `gate: check ${builtin.id} runs the aletha CLI, but no entry script is known; pass cliEntry`,
  );
}

/**
 * Where and how long the fixes and checks run, the clock a check's seconds are read from, and the
 * process groups the gate's signal handler kills.
 */
interface RunContext {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly budgetSeconds: number;
  /** `performance.now()` value at which the budget ends. */
  readonly deadline: number;
  readonly clock: () => number;
  readonly groups: ProcessGroups;
}

/** Refuses `--fix` together with `--root`: a judge never writes the tree it judges. */
function refuseFixWithRoot(options: GateRunOptions): void {
  if (options.fix !== true || options.root === undefined) return;
  throw new GateRefusal("gate: --fix writes the tree it judges; run it without --root");
}

/** What `runFixes` did: how many fixes it started, and the check whose fix timed out, if one did. */
interface FixRun {
  readonly ran: number;
  readonly hung?: string;
}

/**
 * Runs the `autofix` of each of `checks` that has one, in file order, until the budget ends; exit
 * codes and output are ignored. A fix still running at the deadline is killed with its process
 * group, and no later fix starts.
 */
async function runFixes(checks: readonly GateCheck[], context: RunContext): Promise<FixRun> {
  let ran = 0;
  for (const check of checks) {
    const autofix = "use" in check ? undefined : check.autofix;
    if (autofix === undefined) continue;
    if (performance.now() >= context.deadline) break;
    ran += 1;
    const run = await executeCheck({ id: check.id }, autofix, context);
    if (run.timedOut) return { ran, hung: check.id };
  }
  return { ran };
}

/**
 * The result of `runGate`; `red` names the checks that failed, in file order (none on green);
 * `fixes`, only with `fix`, counts the `autofix` commands started. `outOfBudget`, only when the
 * run is red and every red check is one the budget ended before it finished (timed out, or never
 * started), names those checks in file order: the run has no verdict on them and found nothing red
 * in the checks that finished.
 */
export interface GateRunResult {
  readonly report: string;
  readonly green: boolean;
  readonly red: readonly string[];
  readonly fixes?: number;
  readonly outOfBudget?: readonly string[];
}

/** The checks of a red run that the budget cut off, when they are all its red checks; else none. */
function outOfBudgetOf(results: readonly TimedResult[]): { outOfBudget?: readonly string[] } {
  const red = results.filter((result) => result.status === "fail");
  if (red.length === 0 || red.some((result) => !("unfinished" in result))) return {};
  return { outOfBudget: red.map(({ id }) => id) };
}

/**
 * The run's result: the report and verdict of `results`, with `fix` the fixes started, and the
 * checks the budget cut off when nothing else is red.
 */
function resultOf(
  results: readonly TimedResult[],
  durations: boolean,
  fixes: FixRun | undefined,
): GateRunResult {
  const red = results.filter((result) => result.status === "fail").map(({ id }) => id);
  return {
    report: renderReport(results, durations),
    green: red.length === 0,
    red,
    ...(fixes === undefined ? {} : { fixes: fixes.ran }),
    ...outOfBudgetOf(results),
  };
}

/**
 * Runs the checks one after another until the budget's `deadline`. Once a check times out or the
 * budget is spent, every later check is red as not run; after the autofix of `hungFix` timed out,
 * every check is, that one naming its fix. Each result carries the seconds `clock` measured from
 * the check's start to its end; 0 for a skipped check and one not run, which never start.
 */
async function runChecks(
  checks: readonly GateCheck[],
  plan: PlanContext,
  context: RunContext,
  hungFix?: string,
): Promise<TimedResult[]> {
  const { deadline, budgetSeconds } = context;
  const results: TimedResult[] = [];
  let spent = hungFix !== undefined;
  for (const check of checks) {
    spent ||= performance.now() >= deadline;
    const planned = planCheck(check, plan);
    if (spent) {
      const unrun = check.id === hungFix ? fixTimedOut : notRun;
      results.push({ ...unrun(check.id, budgetSeconds), seconds: 0 });
    } else if ("skip" in planned)
      results.push({ id: check.id, status: "skip", reason: planned.skip, seconds: 0 });
    else {
      const { command, fix = check.fix, expect } = planned;
      const started = context.clock();
      const run = await executeCheck({ id: check.id, fix, expect }, command, context);
      spent = run.timedOut;
      results.push({ ...run.result, seconds: (context.clock() - started) / 1000 });
    }
  }
  return results;
}

/**
 * Runs the fixes (with `fix`) and the checks with SIGINT, SIGTERM and SIGHUP handlers installed
 * once before the first and removed after the last (#217): a signal kills the running fix's or
 * check's process group and is raised again, so the gate ends by it. Handlers installed per check
 * would be removed between two checks, and libuv drops a signal it caught but had not dispatched
 * when its last listener goes; installed around the loop, a signal caught as one check ends is
 * dispatched once the gate returns to the event loop and ends it with no report.
 */
async function runForwarded(
  checks: readonly GateCheck[],
  plan: PlanContext,
  unforwarded: Omit<RunContext, "groups">,
  fix: boolean,
): Promise<{ fixes: FixRun | undefined; results: TimedResult[] }> {
  const context = { ...unforwarded, groups: new ProcessGroups() };
  const release = forwardSignals(() => {
    context.groups.killAll();
  });
  try {
    const fixes = fix ? await runFixes(checks, context) : undefined;
    return { fixes, results: await runChecks(checks, plan, context, fixes?.hung) };
  } finally {
    release();
  }
}

/** The local folder that judges a local-mode run, with the work tree's top level it judges. */
interface LocalJudge {
  readonly folder: string;
  readonly top: string;
}

/**
 * The local judge of a run started in `caller` (docs/architecture/local-mode.md): the local folder
 * and the work tree's top level when `caller` is in a git work tree whose state root is its local
 * folder; undefined outside git and when the state root is the work tree (tracked or no setup). A
 * relative `ALETHA_HOME` is a refusal, one line.
 */
function localJudge(
  caller: string,
  env: NodeJS.ProcessEnv,
): LocalJudge | { refusal: string } | undefined {
  let top: string;
  try {
    top = workTreeTop(caller, { env });
  } catch (error) {
    if (error instanceof LocalError) return undefined;
    throw error;
  }
  try {
    const folder = stateRoot(top, { env });
    return folder === top ? undefined : { folder, top };
  } catch (error) {
    if (!(error instanceof LocalError)) throw error;
    return { refusal: `gate: ${error.message}` };
  }
}

/**
 * Runs the checks of the gate config at `configPath` and returns the report and the verdict. The
 * config is read from the caller's directory (`cwd`); the checks run in the judged tree (`root`,
 * default `cwd`) with `ALETHA_GATE_ROOT` and `ALETHA_GATE_JUDGE` naming the two. Without
 * `configPath` and `root`, in a work tree whose state root is its local folder (local mode), the
 * local folder judges: its `.aletha/gate.json` and policy are read, the work tree's top level is
 * judged, and the built-ins read the local folder's files (`PlanContext.stateRoot`); otherwise
 * `configPath` defaults to `.aletha/gate.json`. With `fix`,
 * the selected checks' `autofix` commands run first (`runFixes`), within the same budget; with
 * `edited`, only the selected checks with an `edit` command run, over the edited files. Rejects
 * with a `GateRefusal`, before running anything, when `fix` comes with `root`, `edited` is empty,
 * comes with `changed`, `fix` or `phase`, or selects no check with an `edit` command, `root` is not a
 * directory, `ALETHA_HOME` is relative when the local folder is looked for, the config is missing
 * or invalid, `options.only` names no known check,
 * `options.phase` selects no check, the budget is not a positive whole number, `base` comes
 * without `changed`, the judge's policy is there but cannot be read when its `base` is needed
 * (`needsPolicyBase`), the changed files of a `changed` run cannot be listed, or a selected
 * built-in check has no CLI entry script to run; with `results` also when that file cannot be
 * replaced or its directory is missing, and after the checks when it cannot be written.
 */
export async function runGate(
  configPath?: string,
  options: GateRunOptions = {},
): Promise<GateRunResult> {
  const caller = resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const local =
    configPath === undefined && options.root === undefined ? localJudge(caller, env) : undefined;
  const judgeOf = local !== undefined && "folder" in local ? local : undefined;
  const configFile =
    configPath ??
    (judgeOf === undefined ? GATE_CONFIG_PATH : join(judgeOf.folder, GATE_CONFIG_PATH));
  // First of all: whatever refuses the run below, no results file of an earlier run stays.
  const sink = openResults(options.results, caller, configFile);
  if (local !== undefined && "refusal" in local) throw new GateRefusal(local.refusal);
  refuseFixWithRoot(options);
  refuseEdited(options);
  const judge = judgeOf?.folder ?? caller;
  const tree = judgeOf?.top ?? judgedTree(options.root, judge);
  const { config, sha256 } = readGateConfigFile(configFile, judge);
  const selected = selectChecks(config.checks, options.only, options.phase);
  const checks = options.edited === undefined ? selected : editChecks(selected);
  const budgetSeconds = budgetOf(config, options.budgetSeconds);
  const defaultBase = needsPolicyBase(options, checks) ? policyBase(judge) : undefined;
  const changedFiles = changedFilesOf(options, tree, env, defaultBase);
  const edited =
    options.edited === undefined ? {} : { editedFiles: editedFiles(options.edited, caller, tree) };
  const cli = cliOf(checks, options.cliEntry ?? process.argv[1]);
  const plan = {
    changedFiles,
    ...edited,
    cli,
    base: options.base,
    defaultBase,
    stateRoot: judgeOf?.folder,
  };
  // Set over any inherited value: a check must not trust an ALETHA_GATE_* the caller passed on.
  const checkEnv = { ...env, ALETHA_GATE_ROOT: tree, ALETHA_GATE_JUDGE: judge };
  const clock = options.clock ?? (() => performance.now());
  // Before the first fix or check: nothing the run starts moves the commit the file names.
  const head = judgedHead(sink, tree, env);
  // The budget starts here: with the first fix under `fix`, else with the first check.
  const deadline = performance.now() + budgetSeconds * 1000;
  const context = { cwd: tree, env: checkEnv, budgetSeconds, deadline, clock };
  const { fixes, results } = await runForwarded(checks, plan, context, options.fix === true);
  const judged = { head, config: { path: configFile, sha256 }, checks: config.checks };
  writeResults(sink, judged, results);
  return resultOf(results, options.durations === true, fixes);
}

interface RunFlags {
  readonly config?: string | undefined;
  readonly root?: string | undefined;
  readonly only?: string | undefined;
  readonly phase?: string | undefined;
  readonly changed?: true | undefined;
  readonly edited?: string[] | undefined;
  readonly base?: string | undefined;
  readonly budget?: string | undefined;
  readonly durations?: true | undefined;
  readonly fix?: true | undefined;
  readonly results?: string | undefined;
  readonly record?: string | undefined;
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

/** The switches and the results file among the flags as `runGate` options, each only when given. */
function switchesOf({ changed, edited, durations, fix, results }: RunFlags): GateRunOptions {
  return {
    ...(changed === undefined ? {} : { changed: true }),
    ...(edited === undefined ? {} : { edited }),
    ...(durations === undefined ? {} : { durations: true }),
    ...(fix === undefined ? {} : { fix: true }),
    ...(results === undefined ? {} : { results }),
  };
}

/** The `runGate` options of the command line flags. */
function optionsOf(flags: RunFlags): GateRunOptions {
  const { root, only, phase, base, budget } = flags;
  // `--only a,,b`: ids trimmed, empty entries dropped; an empty list is refused by `runGate`.
  const ids = only
    ?.split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  return {
    ...(root === undefined ? {} : { root }),
    ...(ids === undefined ? {} : { only: ids }),
    ...(phase === undefined ? {} : { phase: phaseFlag(phase) }),
    ...(base === undefined ? {} : { base }),
    ...(budget === undefined ? {} : { budgetSeconds: budgetFlag(budget) }),
    ...switchesOf(flags),
  };
}

/** On stderr when `--fix` found no `autofix` among the selected checks; the report stays as is. */
const NO_FIXES = "gate: --fix: no selected check has an autofix command; nothing was repaired";

/** `aletha gate run`: prints the report (or the refusal on stderr); returns the exit code. */
async function runCommand(flags: RunFlags): Promise<number> {
  try {
    // Before the flags are read: a run refused for a bad --phase or --budget leaves no file either.
    openResults(flags.results, process.cwd(), flags.config ?? GATE_CONFIG_PATH);
    const { report, green, fixes, note } = await recordedRun(flags, () =>
      runGate(flags.config, optionsOf(flags)),
    );
    if (fixes === 0) console.error(NO_FIXES);
    console.log(report);
    process.stderr.write(note);
    return green ? 0 : 1;
  } catch (error) {
    if (!(error instanceof GateRefusal)) throw error;
    console.error(error.message);
    return 1;
  }
}

/**
 * Adds `aletha gate run [--config <path>] [--root <dir>] [--only a,b] [--phase static|exec]
 * [--changed [--base <ref>]] [--edited <path…>] [--budget <s>] [--durations] [--fix]
 * [--results <file>] [--record pre-push]`.
 */
export function addRunCommand(gate: Command): void {
  gate
    .command("run")
    .description("run the checks of the gate config in file order; exit 1 when one is red")
    .option(
      "--config <path>",
      `gate config, read from the working directory (default: ${GATE_CONFIG_PATH}; in local mode the local folder's)`,
    )
    .option(
      "--root <dir>",
      "judge the tree at <dir>: checks, --changed and built-ins run there; the config never comes from it",
    )
    .option("--only <ids>", "comma-separated ids of the checks to run")
    .option(
      "--phase <phase>",
      `run only the checks of one phase: ${GATE_PHASES.join(" or ")} (a check without phase is exec)`,
    )
    .option("--changed", "run checks with files on the changed files only; skip those with none")
    .option(
      "--base <ref>",
      `the ref --changed measures from, also for aletha/map-drift checks (default: base of .aletha/policy.json, else ${DEFAULT_BASE})`,
    )
    .option(
      "--edited <paths...>",
      "run only the checks with an edit command, over these edited files inside the judged tree",
    )
    .option("--budget <seconds>", "seconds the whole run may take (default: budgetSeconds or 120)")
    .option("--durations", "end each check's line with its seconds: ✔ test (12.3 s)")
    .option(
      "--fix",
      "first run each selected check's autofix command in this tree, within the budget; refused with --root",
    )
    .option(
      "--results <file>",
      `also write the result as JSON: each check, and a conclusion for each of the groups ${GATE_GROUPS.join(", ")}`,
    )
    .option(
      "--record <source>",
      "on a red run in a ticket branch, add a line to the ticket's rounds.jsonl: pre-push",
    )
    .action(async (flags: RunFlags) => {
      process.exitCode = await runCommand(flags);
    });
}
