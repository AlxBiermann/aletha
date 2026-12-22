import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { lintFeatureMap } from "@aletha/core";
import { Command, Option } from "commander";
import { driftMaps } from "./drift.ts";
import { DEFAULT_LOCATION, defaultFeatureFiles, featureFiles } from "./files.ts";
import { STALE_FORMATS, runMapStale } from "./stale.ts";
import type { StaleOptions } from "./stale.ts";
import { mapStates } from "./states.ts";

/**
 * Lints the feature-map files in `dir` (default: every verify skill) under `root` (default: the
 * working directory); returns the exit code. With `root` every relative path is shown joined to
 * it; an absolute `dir` stays as it is.
 */
function lintMaps(dir: string | undefined, root: string | undefined): number {
  const shown = (path: string) =>
    root === undefined || isAbsolute(path) ? path : join(root, path);
  const location = shown(dir ?? DEFAULT_LOCATION);
  let files: string[];
  try {
    const base = root ?? ".";
    files = (dir === undefined ? defaultFeatureFiles(base) : featureFiles(dir, base)).map(shown);
  } catch (error) {
    console.error(`map lint: cannot read ${location}`);
    console.error(`  ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (files.length === 0) {
    console.error(`map lint: no feature-map files in ${location}`);
    return 1;
  }
  let count = 0;
  for (const file of files) {
    for (const finding of lintFeatureMap(readFileSync(file, "utf8"))) {
      console.error(`${file}:${String(finding.line)} ${finding.message}`);
      count++;
    }
  }
  if (count > 0) {
    console.error(`map lint: ${String(count)} finding(s) in ${String(files.length)} file(s)`);
    return 1;
  }
  console.log(`map lint ok: ${String(files.length)} file(s)`);
  return 0;
}

/**
 * `aletha map lint [dir] [--root <dir>]`, `aletha map drift --base <ref>`,
 * `aletha map stale [--ref <ref>] [--root <dir>] [--format text|json]` and
 * `aletha map states <map.md> [--mermaid]`.
 */
export function mapCommand(): Command {
  const map = new Command("map").description("inspect the feature map of the verify skills");
  map
    .command("lint")
    .description(
      `validate feature-map files (default: ${DEFAULT_LOCATION}/*.md, without README.md)`,
    )
    .argument("[dir]", "directory whose *.md files (without README.md) are feature maps")
    .option(
      "--root <dir>",
      "the folder whose .agents/skills/verify-*/features are linted, and that [dir] is relative to (default: the working directory)",
    )
    .action((dir: string | undefined, { root }: { root?: string }) => {
      process.exitCode = lintMaps(dir, root);
    });
  map
    .command("drift")
    .description(
      "fail when files a feature map covers changed since a base ref but the map file did not",
    )
    .requiredOption("--base <ref>", "compare `git diff <ref>...HEAD` (for example origin/main)")
    .action(({ base }: { base: string }) => {
      process.exitCode = driftMaps(base);
    });
  map
    .command("stale")
    .description(
      "list the verified feature maps whose covered files changed after their last verification, from the first-parent history of a ref; offline, exit 0 whatever it finds",
    )
    .option("--ref <ref>", "branch, tag or commit whose maps and history to read", "main")
    .option("--root <dir>", "the repository to read (default: the working directory)")
    .addOption(
      new Option("--format <format>", "output format").choices(STALE_FORMATS).default("text"),
    )
    .action((options: StaleOptions) => {
      process.exitCode = runMapStale(options);
    });
  map
    .command("states")
    .description(
      "check the state machine of one feature map (its aletha-states block): every reachable transition against its rules, with a shortest event trace to a broken one",
    )
    .argument("<map.md>", "the feature-map file")
    .option("--mermaid", "print the machine as a Mermaid stateDiagram-v2 instead of its counts")
    .action((file: string, { mermaid }: { mermaid?: boolean }) => {
      process.exitCode = mapStates(file, mermaid === true);
    });
  return map;
}
