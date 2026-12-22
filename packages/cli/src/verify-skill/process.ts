import { spawnSync } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { rmSync } from "node:fs";
import type { VerifyRecordedSession, VerifySessionDriver } from "@aletha/core";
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
 * kills every registered group (the `ctx.start` processes among them, without their grace), runs
 * `beforeRemove` (close the driver sessions), removes the temp dirs and is raised again, so the
 * CLI ends as it would have. A group is registered in the same step as its spawn and a handler
 * runs only from the event loop, so none is missed. Returns the handlers' remover.
 */
export function guardSignals(resources: RunResources, beforeRemove: () => void): () => void {
  return forwardSignals(() => {
    resources.killAll();
    beforeRemove();
    resources.removeTempDirs();
  });
}

/** Seconds the closing of a driver's session may take. */
export const CLOSE_SECONDS = 60;

/**
 * How `closeSessionNow` ended: the session was open and is closed, was not open, or `driver`
 * could not close it.
 */
export type SessionClose =
  | { readonly state: "closed" | "not open" }
  | { readonly state: "failed"; readonly driver: VerifySessionDriver; readonly reason: string };

/**
 * Closes `session` the way a run closes its own: `aletha drive <driver> close --session <name>`
 * for each driver it used, run by the CLI `cli` in the folder the run's calls ran in, with the
 * run's environment `env` (Playwright keys the session's socket by the temp dir), each killed
 * after `CLOSE_SECONDS`. Every driver is tried; the first failure is the result. Synchronous, for
 * a signal handler and for `aletha verify cleanup`; never a kill by PID.
 */
export function closeSessionNow(
  cli: { readonly node: string; readonly script: string },
  session: VerifyRecordedSession,
  env: NodeJS.ProcessEnv,
): SessionClose {
  const results = session.drivers.map((driver) => closeDriver(cli, session, driver, env));
  return (
    results.find(({ state }) => state === "failed") ??
    results.find(({ state }) => state === "closed") ?? { state: "not open" }
  );
}

/** Closes what one driver keeps of `session`. */
function closeDriver(
  cli: { readonly node: string; readonly script: string },
  session: VerifyRecordedSession,
  driver: VerifySessionDriver,
  env: NodeJS.ProcessEnv,
): SessionClose {
  const args = [cli.script, "drive", driver, "close", "--session", session.name];
  const result = spawnSync(cli.node, args, {
    cwd: session.cwd,
    env,
    encoding: "utf8",
    timeout: CLOSE_SECONDS * 1000,
    killSignal: "SIGKILL",
  });
  const lines = `${result.stdout}${result.stderr}`.trim().split("\n");
  if (result.error === undefined && result.status === 0) {
    const notOpen = lines.includes(`closed: session ${session.name} was not open`);
    return { state: notOpen ? "not open" : "closed" };
  }
  const ended = result.status === null ? `killed by ${String(result.signal)}` : "failed";
  return {
    state: "failed",
    driver,
    reason: result.error?.message ?? `${ended}: ${lines[0] ?? ""}`,
  };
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
