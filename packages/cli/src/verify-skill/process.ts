import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { rmSync } from "node:fs";

/**
 * Sends `signal` (default SIGKILL; 0 only probes) to the process group `pid` leads; true when it
 * was delivered (on Linux also to a group of unreaped zombies only). A group that is gone
 * (`ESRCH`) or holds only zombies (`EPERM` on macOS) needs nothing more (the gate runner's
 * `killGroup`; one shared copy is #332).
 */
export function killGroup(
  pid: number | undefined,
  signal: NodeJS.Signals | 0 = "SIGKILL",
): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ESRCH" && code !== "EPERM") throw error;
    return false;
  }
}

/**
 * Where time passes for the runner: `after(ms)` is a signal that aborts `ms` milliseconds from
 * now. The runner never sets a timer of its own; tests pass a clock whose signals they abort.
 */
export interface Clock {
  after(ms: number): AbortSignal;
}

export const SYSTEM_CLOCK: Clock = { after: (ms) => AbortSignal.timeout(ms) };

/** Resolves true when `promise` settles first, false when `signal` aborts first. */
export function settlesBefore(promise: Promise<unknown>, signal: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      resolve(false);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    });
  });
}

/**
 * What one run started and must clean up whatever happens: the process groups running now, the
 * `stop` of every `ctx.start` process and the temp dirs made so far. A signal, the run's end and
 * the budget use it. `onGroup` hears of each group as it is spawned, before anything else runs, so
 * the run's process record names it even if the CLI is killed right after.
 */
export class RunResources {
  readonly groups = new Set<number>();
  readonly tempDirs: string[] = [];
  readonly stoppers = new Map<number, () => Promise<void>>();
  readonly #onGroup: (pid: number, command: string) => void;

  constructor(onGroup: (pid: number, command: string) => void = () => undefined) {
    this.#onGroup = onGroup;
  }

  /** Registers the group `pid` leads, spawned for `command`. */
  addGroup(pid: number, command: string): void {
    this.groups.add(pid);
    this.#onGroup(pid, command);
  }

  killAll(): void {
    for (const pid of this.groups) killGroup(pid);
  }

  /** Stops every `ctx.start` process the graceful way (SIGTERM, then SIGKILL after the grace). */
  async stopAll(): Promise<void> {
    await Promise.all([...this.stoppers.values()].map((stop) => stop()));
  }

  /** Removes the temp dirs; retries a directory a killed process was still writing into. */
  removeTempDirs(): void {
    for (const dir of this.tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

const FORWARDED: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Installs SIGINT, SIGTERM and SIGHUP handlers before the first spawn: a signal kills every
 * registered group (the `ctx.start` processes among them, without their grace), removes the temp
 * dirs and is raised again, so the CLI ends as it would have. A handler runs only from the event
 * loop, so never between a spawn and its group being registered. Returns the handlers' remover.
 */
export function guardSignals(resources: RunResources): () => void {
  function release(): void {
    for (const signal of FORWARDED) process.removeListener(signal, handler);
  }
  function handler(signal: NodeJS.Signals): void {
    release();
    try {
      resources.killAll();
      resources.removeTempDirs();
    } finally {
      process.kill(process.pid, signal);
    }
  }
  for (const signal of FORWARDED) process.on(signal, handler);
  return release;
}

/** How a supervised process ended; `error` when it could not be spawned. */
export interface GroupExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error: string | null;
}

/** A process group being supervised: the leader, its exit, and its end (exit and pipes closed). */
export interface Supervised {
  readonly child: ChildProcess | null;
  /** Resolves at the leader's exit, after the rest of its group was killed. */
  readonly exited: Promise<Pick<GroupExit, "code" | "signal">>;
  /** Resolves once the pipes closed after the exit. Never rejects. */
  readonly ended: Promise<GroupExit>;
  /** Whether the leader's exit was seen: from then on its PID may belong to another process. */
  readonly hasExited: () => boolean;
}

/**
 * Spawns `command` as the leader of a new process group, registered in `resources` until it ends.
 * It ends when its pipes close after its exit; at the exit the rest of its group is killed (unless
 * `keepGroup()` says a graceful stop gives it time), so only a process that left the group can
 * hold the pipes open. At the `budget` the group is killed, and pipes still held after the exit
 * are closed from this side.
 */
export function superviseGroup(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
  scope: {
    readonly resources: RunResources;
    readonly budget: AbortSignal;
    readonly keepGroup?: () => boolean;
  },
): Supervised {
  let child: ChildProcess;
  try {
    child = spawn(command, args, { ...options, detached: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const exit = { code: null, signal: null };
    return {
      child: null,
      exited: Promise.resolve(exit),
      ended: Promise.resolve({ ...exit, error: message }),
      hasExited: () => true,
    };
  }
  const { pid } = child;
  if (pid !== undefined) scope.resources.addGroup(pid, command);
  let exit: Pick<GroupExit, "code" | "signal"> | null = null;
  let markExited: (value: Pick<GroupExit, "code" | "signal">) => void = () => undefined;
  const exited = new Promise<Pick<GroupExit, "code" | "signal">>((resolve) => {
    markExited = resolve;
  });
  const ended = new Promise<GroupExit>((resolve) => {
    let error: string | null = null;
    const closePipes = (): void => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const onBudget = (): void => {
      killGroup(pid);
      if (exit !== null) closePipes();
    };
    scope.budget.addEventListener("abort", onBudget, { once: true });
    child.on("error", (spawnError) => (error = spawnError.message));
    child.on("exit", (code, signal) => {
      exit = { code, signal };
      if (scope.keepGroup?.() !== true) killGroup(pid);
      if (scope.budget.aborted) closePipes();
      markExited(exit);
    });
    // A process that cannot be spawned emits `error` and `close`, never `exit`.
    child.on("close", (code, signal) => {
      scope.budget.removeEventListener("abort", onBudget);
      if (pid !== undefined) scope.resources.groups.delete(pid);
      exit ??= { code, signal };
      markExited(exit);
      resolve({ ...exit, error });
    });
  });
  return { child, exited, ended, hasExited: () => exit !== null };
}
