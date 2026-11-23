import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { realpathSync, rmSync } from "node:fs";
import { delimiter, isAbsolute, relative, sep } from "node:path";

/**
 * Caller variables a check's environment keeps: what a shell, a package manager's store and the
 * locale need. Everything else stays out: tokens (`GITHUB_TOKEN`, `GH_TOKEN`), the App's
 * `TRELLIS_*`, a hook's `GIT_*` (it would point git at the repository) and `npm_config_*`.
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
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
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

/** How one command in a copy ended. */
export interface RunResult {
  /** stdout and stderr in the order the command wrote them. */
  readonly output: string;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly overflow: boolean;
  readonly spawnError: Error | undefined;
}

/**
 * What the signal handlers clean up: the process group running now (`pid`, set right after each
 * spawn) and the temp directories made so far.
 */
export interface Guard {
  pid: number | undefined;
  readonly dirs: string[];
}

/**
 * Kills the process group `pid` leads. A group that is gone (`ESRCH`) or holds only zombies
 * (`EPERM` on macOS) needs nothing more (the gate runner's `killGroup`).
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

/** Removes `dirs`; retries a directory a killed process was still writing into. */
export function removeDirs(dirs: readonly string[]): void {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

const FORWARDED: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Installs SIGINT, SIGTERM and SIGHUP handlers before the first copy or spawn (#215): a signal
 * kills the running group, removes the copies and is raised again, so `propose` ends as it would
 * have. A handler runs only from the event loop, so never between a spawn and its `pid` being set.
 * Returns the guard to fill and the handlers' remover.
 */
export function guardSignals(): { guard: Guard; release: () => void } {
  const guard: Guard = { pid: undefined, dirs: [] };
  function release(): void {
    for (const signal of FORWARDED) process.removeListener(signal, handler);
  }
  function handler(signal: NodeJS.Signals): void {
    release();
    try {
      killGroup(guard.pid);
      removeDirs(guard.dirs);
    } finally {
      process.kill(process.pid, signal);
    }
  }
  for (const signal of FORWARDED) process.on(signal, handler);
  return { guard, release };
}

/** Starts `command` with `/bin/sh` in `cwd` as the leader of a new group, stderr into stdout. */
function start(command: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn("/bin/sh", ["-c", `exec 2>&1\n${command}`], {
    cwd,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

interface Ending {
  timedOut: boolean;
  overflow: boolean;
  spawnError: Error | undefined;
}

/**
 * Runs `command` in `cwd` until its shell exits or `limits.timeoutSeconds` pass, with the gate
 * runner's mechanism: an `AbortSignal.timeout` budget, no timer of its own (#282), the whole group
 * killed at the budget and after the shell exits. `guard.pid` names the group while it runs.
 */
export function runInCopy(
  command: string,
  cwd: string,
  limits: RunLimits,
  guard: Guard,
): Promise<RunResult> {
  // The executor form: `Promise.withResolvers` is ES2024, beyond the packages' `lib`.
  return new Promise((resolve) => {
    watch(start(command, cwd, limits.env), limits.timeoutSeconds, guard, resolve);
  });
}

/** Collects `child`'s output, kills its group at the budget, and resolves once it ended. */
function watch(
  child: ChildProcess,
  timeoutSeconds: number,
  guard: Guard,
  resolve: (result: RunResult) => void,
): void {
  const ending: Ending = { timedOut: false, overflow: false, spawnError: undefined };
  let output = "";
  guard.pid = child.pid;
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
  const budget = AbortSignal.timeout(timeoutSeconds * 1000);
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
    guard.pid = undefined;
    child.stdout?.destroy();
    child.stderr?.destroy();
    resolve({ output, code, signal, ...ending });
  };
  child.on("error", (error) => (ending.spawnError = error));
  child.on("exit", (code, signal) => {
    killGroup(child.pid);
    finish(code, signal);
  });
  // A shell that cannot be spawned emits `error` and `close`, never `exit`.
  child.on("close", finish);
}
