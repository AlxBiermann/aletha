// The meter of a running agent (docs/architecture/factory.md, "Budgets"): its tokens read from the
// session files its harness writes, and the watch that ends the run over its limit.
import { readFileSync } from "node:fs";
import { sessionUsage } from "@aletha/core";
import { findSessions, findSubagentSessions } from "../usage/index.ts";
import type { SessionFile } from "../usage/index.ts";
import { settlesBefore } from "../verify-skill/index.ts";
import type { Clock } from "../verify-skill/index.ts";

/** Where the agent's sessions are and how many tokens they may use in all. */
export interface MeterQuery {
  readonly home: string;
  /** The agent's work tree, symlinks resolved, as harnesses record it. */
  readonly root: string;
  readonly since: Date;
  /** The agent's environment: it can name another folder for the session files. */
  readonly env: NodeJS.ProcessEnv;
  readonly limit: number;
}

/**
 * `unknown`: no session with a token count was found, or one could not be read; `tokens` is null
 * exactly then.
 */
export interface MeterReading {
  readonly state: "within" | "spent" | "unknown";
  readonly tokens: number | null;
}

/** The time between two readings. */
const POLL_MS = 5000;
/** How long a run may go on without a reading before it ends as unmeasured. */
const UNMEASURED_MS = 60_000;

/** The tokens of one session file; null when it cannot be read: gone, refused or too long. */
function tokensOf({ file, format }: SessionFile): number | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error)) throw error;
    return null;
  }
  return sessionUsage(format, text).reduce(
    (sum, model) => sum + model.input + model.output + model.cacheRead + model.cacheWrite,
    0,
  );
}

/** Reads the tokens the agent's sessions used so far, those of its omp subagents included. */
export function meterRun(query: MeterQuery): MeterReading {
  const nested = findSubagentSessions({ ...query, worktrees: [query.root] });
  const sessions = [...findSessions(query).sessions, ...nested.sessions];
  const counts = sessions.map(tokensOf);
  const tokens = counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  if (tokens === 0 || counts.includes(null)) return { state: "unknown", tokens: null };
  return { state: tokens > query.limit ? "spent" : "within", tokens };
}

/** A run being watched: how to read its meter, its exit, and how to end it. */
export interface WatchedRun {
  readonly read: () => MeterReading;
  readonly exited: Promise<unknown>;
  readonly stop: () => void;
  readonly clock: Clock;
  readonly now: () => number;
}

/** How the watch ended: `end` is why the run failed its budget, null when it did not. */
export interface WatchResult {
  readonly end: "budget-spent" | "unmeasured" | null;
  /** Whether the watch ended the run; false when it exited by itself. */
  readonly stopped: boolean;
  /** The highest count read; null for an unmeasured run, whatever was read before. */
  readonly tokens: number | null;
}

/**
 * Reads the meter until the run exits, and once more after it. Ends the run at the first reading
 * over the limit, and when there was no count for more than a minute: a run nobody measures has no
 * hard limit.
 */
export async function watchRun(run: WatchedRun): Promise<WatchResult> {
  const seen: { tokens: number | null; at: number } = { tokens: null, at: run.now() };
  const read = (): MeterReading["state"] => {
    const reading = run.read();
    if (reading.tokens !== null) {
      seen.tokens = Math.max(seen.tokens ?? 0, reading.tokens);
      seen.at = run.now();
    }
    return reading.state;
  };
  while (!(await settlesBefore(run.exited, run.clock.after(POLL_MS)))) {
    const spent = read() === "spent";
    if (!spent && run.now() - seen.at <= UNMEASURED_MS) continue;
    run.stop();
    await run.exited;
    read();
    if (!spent) return { end: "unmeasured", stopped: true, tokens: null };
    return { end: "budget-spent", stopped: true, tokens: seen.tokens };
  }
  const last = read();
  if (last === "unknown") return { end: "unmeasured", stopped: false, tokens: null };
  const end = last === "spent" ? "budget-spent" : null;
  return { end, stopped: false, tokens: seen.tokens };
}
