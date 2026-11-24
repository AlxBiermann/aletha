import { spawnSync } from "node:child_process";
import { VERIFY_PS_COLUMNS, parseVerifyProcessTable } from "@trellis/core";
import type { VerifyProcessEntry } from "@trellis/core";

/** `ps` prints start times in one fixed form: C locale, UTC. */
const PS_ENV = { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C", TZ: "UTC" };

/**
 * The process table from `ps`: every process, or those among `pids`. Null when `ps` cannot be run
 * or fails; `ps -p` exiting 1 with no output means none of `pids` exists.
 */
export function processTable(pids?: readonly number[]): Map<number, VerifyProcessEntry> | null {
  const select = pids === undefined ? ["-A"] : ["-p", pids.join(",")];
  const result = spawnSync("ps", [...select, "-o", VERIFY_PS_COLUMNS], {
    encoding: "utf8",
    env: PS_ENV,
  });
  if (result.error !== undefined) return null;
  const none = pids !== undefined && result.status === 1 && result.stdout.trim() === "";
  if (result.status !== 0 && !none) return null;
  return parseVerifyProcessTable(result.stdout);
}

/**
 * The start time of process `pid` as `ps` tells it; null when the process is gone already.
 * Throws when `ps` cannot be run, so a caller never records a process it cannot identify later.
 */
export function startTime(pid: number): string | null {
  const table = processTable([pid]);
  if (table === null) throw new Error(`ps -p ${String(pid)} failed, so its start time is unknown`);
  return table.get(pid)?.started ?? null;
}
