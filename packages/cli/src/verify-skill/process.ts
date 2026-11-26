import type { SpawnOptions } from "node:child_process";
import { rmSync } from "node:fs";
import { ProcessGroups, forwardSignals, superviseGroup } from "../process/index.ts";
import type { Supervised } from "../process/index.ts";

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
 * What one run started and must clean up whatever happens: the process groups running now (the
 * CLI's `ProcessGroups`), the `stop` of every `ctx.start` process and the temp dirs made so far. A
 * signal, the run's end and the budget use it. `onGroup` hears of each group as it is spawned,
 * before anything else runs, so the run's process record names it even if the CLI is killed right
 * after.
 */
export class RunResources extends ProcessGroups {
  readonly tempDirs: string[] = [];
  readonly stoppers = new Map<number, () => Promise<void>>();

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

/**
 * Installs SIGINT, SIGTERM and SIGHUP handlers (`forwardSignals`) before the first spawn: a signal
 * kills every registered group (the `ctx.start` processes among them, without their grace),
 * removes the temp dirs and is raised again, so the CLI ends as it would have. A group is
 * registered in the same step as its spawn and a handler runs only from the event loop, so none
 * is missed. Returns the handlers' remover.
 */
export function guardSignals(resources: RunResources): () => void {
  return forwardSignals(() => {
    resources.killAll();
    resources.removeTempDirs();
  });
}

/**
 * Spawns `command` as the leader of a new process group registered in `resources`, on the CLI's
 * one runner (`superviseGroup`). A process that cannot be spawned at all (`spawn` throws) is
 * reported as ended with the error instead, so every call's transcript says why.
 */
export function startGroup(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
  scope: {
    readonly resources: RunResources;
    readonly budget: AbortSignal;
    readonly keepGroup?: () => boolean;
  },
): Supervised {
  try {
    return superviseGroup(command, args, options, { ...scope, groups: scope.resources });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const exit = { code: null, signal: null, error: message };
    return {
      child: null,
      exited: Promise.resolve(exit),
      ended: Promise.resolve(exit),
      hasExited: () => true,
    };
  }
}
