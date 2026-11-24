import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { rmSync } from "node:fs";

/**
 * Kills the process group `pid` leads. A group that is gone (`ESRCH`) or holds only zombies
 * (`EPERM` on macOS) needs nothing more (the gate runner's `killGroup`; one shared copy is #332).
 */
export function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ESRCH" && code !== "EPERM") throw error;
  }
}

/**
 * What one run started and must clean up whatever happens: the process groups running now and the
 * temp dirs made so far. A signal, the run's end and the budget use it; #369 registers the
 * processes `ctx.start` starts here too.
 */
export class RunResources {
  readonly groups = new Set<number>();
  readonly tempDirs: string[] = [];

  killAll(): void {
    for (const pid of this.groups) killGroup(pid);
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
 * registered group, removes the temp dirs and is raised again, so the CLI ends as it would have.
 * A handler runs only from the event loop, so never between a spawn and its group being
 * registered. Returns the handlers' remover.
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

/**
 * Spawns `command` as the leader of a new process group, registered in `resources` until it ends.
 * It ends when its pipes close after its exit; at the exit the rest of its group is killed, so
 * only a process that left the group can hold the pipes open. At the `budget` the group is killed,
 * and pipes still held after the exit are closed from this side. Never rejects.
 */
export function superviseGroup(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
  scope: { readonly resources: RunResources; readonly budget: AbortSignal },
): { child: ChildProcess | null; ended: Promise<GroupExit> } {
  let child: ChildProcess;
  try {
    child = spawn(command, args, { ...options, detached: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { child: null, ended: Promise.resolve({ code: null, signal: null, error: message }) };
  }
  const { pid } = child;
  if (pid !== undefined) scope.resources.groups.add(pid);
  const ended = new Promise<GroupExit>((resolve) => {
    let exit: Pick<GroupExit, "code" | "signal"> | null = null;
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
      killGroup(pid);
      if (scope.budget.aborted) closePipes();
    });
    // A process that cannot be spawned emits `error` and `close`, never `exit`.
    child.on("close", (code, signal) => {
      scope.budget.removeEventListener("abort", onBudget);
      if (pid !== undefined) scope.resources.groups.delete(pid);
      resolve({ ...(exit ?? { code, signal }), error });
    });
  });
  return { child, ended };
}
