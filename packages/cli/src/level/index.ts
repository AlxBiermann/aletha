import { GITHUB_SNAPSHOT_PATH, levelTable } from "@aletha/core";
import { Command, Option } from "commander";
import { LEVEL_FORMATS, runLevel } from "./level.ts";
import type { LevelOptions } from "./level.ts";

// What the factory's automations ask before they merge, and the watch before it switches off.
export { levelNow } from "./level.ts";
export type { LevelNow } from "./level.ts";
// What the cockpit's overview renders: the judgement the command prints.
export { judge as judgeLevels } from "./level.ts";

/**
 * `aletha level [--ref <ref>] [--until <date>] [--window <days>] [--min-sample <n>]
 * [--github <file>] [--format text|json]` (K-1): the maturity levels with their criteria, judged on the numbers of
 * `aletha metrics summary` for the same options and on the repository signals of the tree of the
 * commit `--ref` names.
 */
export function levelCommand(): Command {
  return new Command("level")
    .description(
      "K-1 maturity levels: every level's criteria with status and measured value, the reached level and the demotion rule, from the numbers of `metrics summary` and the files of the judged commit; offline",
    )
    .option("--ref <ref>", "branch, tag or commit whose first-parent history to read", "main")
    .option("--until <YYYY-MM-DD>", "the day to judge, in UTC (default: today)")
    .option(
      "--window <days>",
      "days of the window ending with --until (1-3660); the default is the level table's period",
      String(levelTable().windowDays),
    )
    .option(
      "--min-sample <n>",
      "fewest changes (CI attempts for the flake rate) in the window that give a rate (≥ 1); the default is the level table's minimum sample, which a lower value does not lower",
      String(levelTable().minSample),
    )
    .option(
      "--github <file>",
      `snapshot of \`metrics fetch\` (e.g. ${GITHUB_SNAPSHOT_PATH}): fills the flake rate and decides which checks are required`,
    )
    .addOption(
      new Option("--format <format>", "output format").choices(LEVEL_FORMATS).default("text"),
    )
    .action((options: LevelOptions) => {
      process.exitCode = runLevel(options);
    });
}
