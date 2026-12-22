import { lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import type { Stats } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VERIFY_OWNER_MARKER,
  VERIFY_PROCESS_RECORD,
  VERIFY_TEMP_PREFIX,
  verifyCleanupPlan,
} from "@aletha/core";
import type { VerifyCleanupPlan, VerifyLeftoverCandidate, VerifyProcessEntry } from "@aletha/core";
import { Command } from "commander";
import { killGroup } from "../process/index.ts";
import { loadVerifySkill } from "./lint.ts";
import { closeSessionNow } from "./process.ts";
import { processTable } from "./ps.ts";
import { probePath } from "./record.ts";
import { runEnvironment, withheldProxyLine } from "./run.ts";
import { locateSkill, targetOptions } from "./target.ts";
import type { TargetOptions } from "./target.ts";

/** Check type and ownership from the same lookup, without following a link. */
function ownedEntry(path: string, uid: number): Stats | null {
  const stat = probePath<Stats>(path, lstatSync);
  return stat?.uid === uid && (stat.mode & 0o022) === 0 ? stat : null;
}

/** A regular file's text if `uid` owns it alone; null when missing, foreign or not a file. */
function readText(path: string, uid: number): string | null {
  if (ownedEntry(path, uid)?.isFile() !== true) return null;
  return probePath(path, (file) => readFileSync(file, "utf8"));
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
    .filter(({ name }) => ownedEntry(join(tempRoot, name), uid)?.isDirectory() === true)
    .map(({ name }) => ({
      name,
      marker: readText(join(tempRoot, name, VERIFY_OWNER_MARKER), uid),
      record: readText(join(tempRoot, name, VERIFY_PROCESS_RECORD), uid),
    }));
}

/**
 * What a cleanup works on: the temp dir, the skill's real path, the process table, the mode, the
 * CLI and environment a recorded session is closed with, and the user whose leftovers count
 * (default this process's).
 */
interface CleanupOptions {
  readonly tempRoot: string;
  readonly skill: string;
  readonly table: ReadonlyMap<number, VerifyProcessEntry>;
  readonly dryRun: boolean;
  readonly cli: { readonly node: string; readonly script: string };
  readonly env: NodeJS.ProcessEnv;
  readonly uid?: number;
}

/** The report: its lines, sorted by folder, the summary last; `ok` false when a close failed. */
interface CleanupReport {
  readonly lines: string[];
  readonly ok: boolean;
}

/** Stops the plan's groups (with `dryRun` only lists them); returns how many it stopped. */
function stopGroups(plan: VerifyCleanupPlan, dryRun: boolean, lines: string[]): number {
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
  return stopped;
}

/**
 * Closes each session the plan names as the run would have (`closeSessionNow`), or with `dryRun`
 * only lists it; returns the dirs whose session could not be closed, whose lines name the command.
 */
function closeSessions(
  plan: VerifyCleanupPlan,
  options: CleanupOptions,
  lines: string[],
): Set<string> {
  const kept = new Set<string>();
  for (const { dir, session } of plan.close) {
    const named = `session ${session.name} of ${dir}`;
    if (options.dryRun) {
      lines.push(`would close ${named}`);
      continue;
    }
    const closed = closeSessionNow(options.cli, session, options.env);
    if (closed.state === "failed") {
      kept.add(dir);
      const by = `aletha drive ${closed.driver} close --session ${session.name}`;
      lines.push(
        `could not close ${named} (${closed.reason}); kept ${dir} for the next cleanup; or close it in ${session.cwd}: ${by}`,
      );
    } else {
      lines.push(closed.state === "closed" ? `closed ${named}` : `${named} was not open`);
    }
  }
  return kept;
}

/**
 * Stops the recorded process groups, closes the recorded driver sessions and removes the temp
 * dirs that earlier runs of `skill` left behind (`verifyCleanupPlan`), or with `dryRun` only
 * lists them. A dir whose session could not be closed stays, so the next cleanup tries again.
 */
export function cleanupLeftovers(options: CleanupOptions): CleanupReport {
  const { tempRoot, dryRun } = options;
  const candidates = leftoverCandidates(tempRoot, options.uid ?? currentUid());
  const plan = verifyCleanupPlan(candidates, options.table, options.skill);
  const lines: string[] = [];
  const stopped = stopGroups(plan, dryRun, lines);
  const kept = closeSessions(plan, options, lines);
  const remove = plan.remove.filter((dir) => !kept.has(dir));
  for (const dir of remove) {
    if (!dryRun) rmSync(join(tempRoot, dir), { recursive: true, force: true, maxRetries: 3 });
    lines.push(`${dryRun ? "would remove" : "removed"} ${dir}`);
  }
  lines.push(summaryLine(dryRun, dryRun ? plan.stop.length : stopped, remove.length));
  return { lines, ok: kept.size === 0 };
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
  const script = process.argv[1];
  if (!loaded.ok || script === undefined) {
    const refusal = loaded.ok ? "cannot tell the CLI's entry script" : loaded.refusal;
    console.error(`verify cleanup: ${refusal}`);
    return 1;
  }
  const table = processTable();
  if (table === null) {
    console.error("verify cleanup: ps could not list the processes, so nothing was touched");
    return 1;
  }
  const withheld = withheldProxyLine(process.env);
  if (withheld !== null) console.log(`verify cleanup: ${withheld}`);
  const report = cleanupLeftovers({
    tempRoot: tmpdir(),
    skill: loaded.root,
    table,
    dryRun: options.dryRun === true,
    cli: { node: process.execPath, script },
    env: runEnvironment(process.env),
  });
  for (const line of report.lines) console.log(line);
  return report.ok ? 0 : 1;
}

/** `aletha verify cleanup [--dry-run]`: what killed runs of the skill left behind, and only that. */
export function cleanupCommand(): Command {
  const command = new Command("cleanup")
    .description(
      "stop the process groups, close the driver sessions and remove the temp dirs that killed runs of a verify skill left behind, only those whose owner process is gone",
    )
    .option("--dry-run", "list what would be stopped, closed and removed; change nothing");
  return targetOptions(command).action((options: TargetOptions & { dryRun?: boolean }) => {
    process.exitCode = cleanup(options);
  });
}
