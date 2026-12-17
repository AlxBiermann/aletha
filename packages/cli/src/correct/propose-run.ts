import type { ChildProcess } from "node:child_process";
import { realpathSync, rmSync } from "node:fs";
import { delimiter, isAbsolute, relative, sep } from "node:path";
import {
  ProcessGroups,
  forwardSignals,
  killGroup,
  runShell,
  superviseGroup,
} from "../process/index.ts";
import type { ShellRun, Supervised } from "../process/index.ts";
import { lookupPath } from "./propose-paths.ts";

/**
 * Caller variables a check's environment keeps: what a shell, a package manager's store and the
 * locale need. Everything else stays out: tokens (`GITHUB_TOKEN`, `GH_TOKEN`), the App's
 * `ALETHA_*`, a hook's `GIT_*` (it would point git at the repository) and `npm_config_*`.
 */
const PASSED = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TZ",
  "TERM",
  "LANG",
  "CI",
  "PNPM_HOME",
  "COREPACK_HOME",
]);

const passes = (key: string): boolean =>
  PASSED.has(key) || key.startsWith("LC_") || /^XDG_[A-Z]+_HOME$/.test(key);

/** `path` with symlinks resolved, or as given when it does not exist. */
function realOrGiven(path: string): string {
  return lookupPath<string>(path, realpathSync.native) ?? path;
}

/** Whether the absolute `entry` is `root` or lies inside it, also through symlinks. */
function inside(root: string, entry: string): boolean {
  return [entry, realOrGiven(entry)].some((path) =>
    [root, realOrGiven(root)].some((dir) => {
      const rel = relative(dir, path);
      return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
    }),
  );
}

/**
 * The environment a check and its setup run with: the passed variables of `env`, colour off, and
 * `PATH` without absolute entries inside the repository at `root` (under pnpm it starts with the
 * repository's `node_modules/.bin`, which the copies must not reach).
 */
export function checkEnvironment(env: NodeJS.ProcessEnv, root: string): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(
    Object.entries(env).filter(([key, value]) => value !== undefined && passes(key)),
  );
  if (kept.PATH !== undefined) {
    const entries = kept.PATH.split(delimiter);
    kept.PATH = entries
      .filter((entry) => !isAbsolute(entry) || !inside(root, entry))
      .join(delimiter);
  }
  return { ...kept, NO_COLOR: "1", FORCE_COLOR: "0" };
}

/** What every run of one proof shares: its budget and its environment. */
export interface RunLimits {
  readonly timeoutSeconds: number;
  readonly env: NodeJS.ProcessEnv;
}

/** A run printing more than this is stopped: no transcript or tail could hold it anyway. */
export const MAX_OUTPUT_MIB = 64;
const MAX_OUTPUT_CHARS = MAX_OUTPUT_MIB * 1024 * 1024;

/**
 * What the signal handlers clean up: the process groups running now (each registered as it is
 * spawned) and the temp directories made so far.
 */
export interface Guard {
  readonly groups: ProcessGroups;
  readonly dirs: string[];
}

/** Removes `dirs`; retries a directory a killed process was still writing into. */
export function removeDirs(dirs: readonly string[]): void {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

/**
 * Installs SIGINT, SIGTERM and SIGHUP handlers (`forwardSignals`) before the first copy or spawn
 * (#215): a signal kills the running group, removes the copies and is raised again, so `propose`
 * ends as it would have. A group joins `guard.groups` in the same step as its spawn, and a handler
 * runs only from the event loop, so none is missed. Every process `propose` runs while they are
 * installed is awaited (`runGrouped`, `runInCopy`): a signal that arrives while one runs is
 * dispatched then, not dropped when `propose` ends with no later await (#417). Returns the guard
 * to fill and the handlers' remover.
 */
export function guardSignals(): { guard: Guard; release: () => void } {
  const guard: Guard = { groups: new ProcessGroups(), dirs: [] };
  const release = forwardSignals(() => {
    guard.groups.killAll();
    removeDirs(guard.dirs);
  });
  return { guard, release };
}

/**
 * Runs `command` in `cwd` until its shell exits or `limits.timeoutSeconds` pass, on the CLI's one
 * process-group runner (`runShell`, as the gate does): an `AbortSignal.timeout` budget, no timer
 * of its own (#282), the whole group killed at the budget, after the shell exits and beyond
 * `MAX_OUTPUT_MIB` of output. The group is in `guard.groups` while it runs.
 */
export function runInCopy(
  command: string,
  cwd: string,
  limits: RunLimits,
  guard: Guard,
): Promise<ShellRun> {
  const budget = AbortSignal.timeout(limits.timeoutSeconds * 1000);
  const options = { cwd, env: limits.env, maxChars: MAX_OUTPUT_CHARS };
  return runShell(command, options, { groups: guard.groups, budget });
}

/** How a process `runGrouped` ran ended, with stdout and stderr apart; `error` when not spawned. */
export interface GroupedRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error: string | null;
}

/** The budget of a `runGrouped` process: none, as `spawnSync` had none; a signal ends it. */
const UNLIMITED = new AbortController().signal;

/** The output a `runGrouped` process may print, as `runGit`'s `maxBuffer` allows (MiB). */
const MAX_GROUPED_MIB = 256;
const MAX_GROUPED_CHARS = MAX_GROUPED_MIB * 1024 * 1024;

/** The group of `command args`, or what kept `spawn` from starting it (`E2BIG`). */
function spawnGrouped(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  guard: Guard,
): (Supervised & { readonly child: ChildProcess }) | string {
  try {
    const stdio: ("ignore" | "pipe")[] = ["ignore", "pipe", "pipe"];
    return superviseGroup(
      command,
      args,
      { ...options, stdio },
      { groups: guard.groups, budget: UNLIMITED },
    );
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Runs `command args` (git, tar) as the leader of a new process group on the CLI's one runner
 * (`superviseGroup`), in `guard.groups` while it runs, and collects its stdout and stderr until
 * its pipes close; beyond `MAX_GROUPED_MIB` of output the group is killed and `error` says so.
 * Awaited, it lets the event loop dispatch a signal that arrives meanwhile, which kills the group
 * (#417).
 */
export async function runGrouped(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  guard: Guard,
): Promise<GroupedRun> {
  const group = spawnGrouped(command, args, options, guard);
  if (typeof group === "string") return { status: null, stdout: "", stderr: "", error: group };
  const out = { stdout: "", stderr: "", overflow: false };
  const collect =
    (stream: "stdout" | "stderr") =>
    (chunk: string): void => {
      if (out.overflow) return;
      out[stream] += chunk;
      if (out.stdout.length + out.stderr.length <= MAX_GROUPED_CHARS) return;
      out.overflow = true;
      killGroup(group.child.pid);
    };
  group.child.stdout?.setEncoding("utf8").on("data", collect("stdout"));
  group.child.stderr?.setEncoding("utf8").on("data", collect("stderr"));
  const { code, error } = await group.ended;
  const overflow = out.overflow ? `printed more than ${String(MAX_GROUPED_MIB)} MiB` : null;
  return { status: code, stdout: out.stdout, stderr: out.stderr, error: error ?? overflow };
}
