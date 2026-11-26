import { lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VERIFY_OWNER_MARKER,
  VERIFY_PROCESS_RECORD,
  VERIFY_TEMP_PREFIX,
  verifyCleanupPlan,
} from "@aletha/core";
import type { VerifyLeftoverCandidate, VerifyProcessEntry } from "@aletha/core";
import { Command } from "commander";
import { killGroup } from "../process/index.ts";
import { loadVerifySkill } from "./lint.ts";
import { processTable } from "./ps.ts";
import { locateSkill, targetOptions } from "./target.ts";
import type { TargetOptions } from "./target.ts";

/** Whether `path` is owned by `uid` and writable by nobody else, so no other user wrote it. */
function ownedAlone(path: string, uid: number): boolean {
  try {
    const stat = lstatSync(path);
    return stat.uid === uid && (stat.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

/** A regular file's text if `uid` owns it alone; null when missing, foreign or not a file. */
function readText(path: string, uid: number): string | null {
  try {
    return lstatSync(path).isFile() && ownedAlone(path, uid) ? readFileSync(path, "utf8") : null;
  } catch {
    return null;
  }
}

/**
 * The `aletha-verify-*` folders directly in `tempRoot` with the texts of their owner marker and
 * process record. A symlink is no folder here, so nothing outside `tempRoot` is ever looked at;
 * a folder or file another user owns or may write is skipped, so no one can plant a record that
 * makes this user's cleanup stop this user's own processes (`/tmp` is shared on Linux).
 */
function leftoverCandidates(tempRoot: string, uid: number): VerifyLeftoverCandidate[] {
  return readdirSync(tempRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(VERIFY_TEMP_PREFIX))
    .filter(({ name }) => ownedAlone(join(tempRoot, name), uid))
    .map(({ name }) => ({
      name,
      marker: readText(join(tempRoot, name, VERIFY_OWNER_MARKER), uid),
      record: readText(join(tempRoot, name, VERIFY_PROCESS_RECORD), uid),
    }));
}

/**
 * What a cleanup works on: the temp dir, the skill's real path, the process table, the mode, and
 * the user whose leftovers count (default this process's).
 */
interface CleanupOptions {
  readonly tempRoot: string;
  readonly skill: string;
  readonly table: ReadonlyMap<number, VerifyProcessEntry>;
  readonly dryRun: boolean;
  readonly uid?: number;
}

/**
 * Stops the recorded process groups and removes the temp dirs that earlier runs of `skill` left
 * behind (`verifyCleanupPlan`), or with `dryRun` only lists them; returns the report's lines,
 * sorted by folder, the summary last.
 */
export function cleanupLeftovers(options: CleanupOptions): string[] {
  const { tempRoot, dryRun } = options;
  const candidates = leftoverCandidates(tempRoot, options.uid ?? currentUid());
  const plan = verifyCleanupPlan(candidates, options.table, options.skill);
  const lines: string[] = [];
  let stopped = 0;
  for (const { dir, pgid, command } of plan.stop) {
    const group = `process group ${String(pgid)} (${command}) of ${dir}`;
    if (dryRun) {
      lines.push(`would stop ${group}`);
    } else if (killGroup(pgid)) {
      stopped += 1;
      lines.push(`stopped ${group}`);
    }
  }
  for (const dir of plan.remove) {
    if (!dryRun) rmSync(join(tempRoot, dir), { recursive: true, force: true, maxRetries: 3 });
    lines.push(`${dryRun ? "would remove" : "removed"} ${dir}`);
  }
  lines.push(summaryLine(dryRun, dryRun ? plan.stop.length : stopped, plan.remove.length));
  return lines;
}

/** This process's user id; -1 where there is none (so nothing counts as owned). */
function currentUid(): number {
  return process.getuid?.() ?? -1;
}

/** The report's last line: what was (or with `dryRun` would be) stopped and removed. */
function summaryLine(dryRun: boolean, groups: number, dirs: number): string {
  const [g, d] = [String(groups), String(dirs)];
  return dryRun
    ? `verify cleanup --dry-run: would stop ${g} process group(s), would remove ${d} temp dir(s)`
    : `verify cleanup: stopped ${g} process group(s), removed ${d} temp dir(s)`;
}

/** `aletha verify cleanup`; returns the exit code. */
function cleanup(options: TargetOptions & { dryRun?: boolean }): number {
  const located = locateSkill(options);
  const loaded = located.ok ? loadVerifySkill(located.value.skillDir) : located;
  if (!loaded.ok) {
    console.error(`verify cleanup: ${loaded.refusal}`);
    return 1;
  }
  const table = processTable();
  if (table === null) {
    console.error("verify cleanup: ps could not list the processes, so nothing was touched");
    return 1;
  }
  const dryRun = options.dryRun === true;
  const tempRoot = tmpdir();
  for (const line of cleanupLeftovers({ tempRoot, skill: loaded.root, table, dryRun })) {
    console.log(line);
  }
  return 0;
}

/** `aletha verify cleanup [--dry-run]`: what killed runs of the skill left behind, and only that. */
export function cleanupCommand(): Command {
  const command = new Command("cleanup")
    .description(
      "stop the process groups and remove the temp dirs that killed runs of a verify skill left behind, only those whose owner process is gone",
    )
    .option("--dry-run", "list what would be stopped and removed; change nothing");
  return targetOptions(command).action((options: TargetOptions & { dryRun?: boolean }) => {
    process.exitCode = cleanup(options);
  });
}
