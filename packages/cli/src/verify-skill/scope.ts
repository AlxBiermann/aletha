import { verifyOneLine, verifyShowUrl } from "@aletha/core";
import type { EvidenceArtifact, VerifyRunFailure, VerifySessionDriver } from "@aletha/core";
import type { RunOutput } from "./output.ts";
import type { Clock, RunResources } from "./process.ts";
import type { RunDirs } from "./run-dirs.ts";

/** The CLI that runs the runner: `node` with its entry script, also for `ctx.aletha`. */
export interface AlethaCli {
  readonly node: string;
  readonly script: string;
}

/** What the runner observed so far; the verdict is computed from it alone. */
export interface RunState {
  readonly steps: readonly string[];
  readonly resolved: string[];
  readonly failures: VerifyRunFailure[];
  current: string | null;
  done: boolean;
  /** The URL `launch` resolved to, shown as `<url>`. */
  url: string | null;
  /** The drivers `ctx.aletha` calls used: each one's session is closed at the end. */
  readonly drivers: Set<VerifySessionDriver>;
  /**
   * The `artifact:` lines of the `ctx.aletha` calls `drive web screenshot`, `video stop` and
   * `trace stop` that exited 0, one per path in call order: the runner prints them before the
   * verdict, so no other output (a driver's, a `ctx.run` command's, a page's) can name one.
   */
  readonly artifacts: EvidenceArtifact[];
}

/**
 * Everything a call needs: where and how commands run, what to record into, where to print, the
 * run's temp dirs and process record, and the clock its waits run on.
 */
export interface CallScope {
  readonly cli: AlethaCli;
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly state: RunState;
  readonly resources: RunResources;
  readonly budget: AbortSignal;
  readonly output: RunOutput;
  readonly dirs: RunDirs;
  readonly clock: Clock;
}

/** Records a failure in `step`, on one line and with the launched URL shown as `<url>`. */
export function record(state: RunState, step: string, message: string): string {
  const shown = verifyShowUrl(verifyOneLine(message), state.url);
  state.failures.push({ step, message: shown });
  return shown;
}
