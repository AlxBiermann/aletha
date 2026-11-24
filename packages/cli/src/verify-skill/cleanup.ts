import { lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VERIFY_OWNER_MARKER,
  VERIFY_PROCESS_RECORD,
  VERIFY_TEMP_PREFIX,
  verifyCleanupPlan,
} from "@trellis/core";
import type { VerifyLeftoverCandidate, VerifyProcessEntry } from "@trellis/core";
import { Command } from "commander";
import { loadVerifySkill } from "./lint.ts";
import { killGroup } from "./process.ts";
import { processTable } from "./ps.ts";
import { locateSkill, targetOptions } from "./target.ts";
import type { TargetOptions } from "./target.ts";

/** A regular file's text; null when it is missing, unreadable or anything but a file. */
function readText(path: string): string | null {
  try {
    return lstatSync(path).isFile() ? readFileSync(path, "utf8") : null;
  } catch {
    return null;
  }
}

/**
 * The `trellis-verify-*` folders directly in `tempRoot` with the texts of their owner marker and
 * process record. A symlink is no folder here, so nothing outside `tempRoot` is ever looked at.
 */
function leftoverCandidates(tempRoot: string): VerifyLeftoverCandidate[] {
  return readdirSync(tempRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(VERIFY_TEMP_PREFIX))
    .map(({ name }) => ({
      name,
      marker: readText(join(tempRoot, name, VERIFY_OWNER_MARKER)),
      record: readText(join(tempRoot, name, VERIFY_PROCESS_RECORD)),
    }));
}

/** What a cleanup works on: the temp dir, the skill's real path, the process table, the mode. */
export interface CleanupOptions {
  readonly tempRoot: string;
  readonly skill: string;
  readonly table: ReadonlyMap<number, VerifyProcessEntry>;
  readonly dryRun: boolean;
}

/**
 * Stops the recorded process groups and removes the temp dirs that earlier runs of `skill` left
 * behind (`verifyCleanupPlan`), or with `dryRun` only lists them; returns the report's lines,
 * sorted by folder, the summary last.
 */
export function cleanupLeftovers(options: CleanupOptions): string[] {
  const { tempRoot, dryRun } = options;
  const plan = verifyCleanupPlan(leftoverCandidates(tempRoot), options.table, options.skill);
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
  const groups = String(dryRun ? plan.stop.length : stopped);
  const dirs = String(plan.remove.length);
  lines.push(
    dryRun
      ? `verify cleanup --dry-run: would stop ${groups} process group(s), would remove ${dirs} temp dir(s)`
      : `verify cleanup: stopped ${groups} process group(s), removed ${dirs} temp dir(s)`,
  );
  return lines;
}

/** `trellis verify cleanup`; returns the exit code. */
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

/** `trellis verify cleanup [--dry-run]`: what killed runs of the skill left behind, and only that. */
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
