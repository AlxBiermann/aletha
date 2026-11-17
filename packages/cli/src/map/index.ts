import { readFileSync } from "node:fs";
import { lintFeatureMap } from "@trellis/core";
import { Command } from "commander";
import { driftMaps } from "./drift.ts";
import { DEFAULT_LOCATION, defaultFeatureFiles, featureFiles } from "./files.ts";

/** Lints the feature-map files in `dir` (default: every verify skill); returns the exit code. */
function lintMaps(dir: string | undefined): number {
  const location = dir ?? DEFAULT_LOCATION;
  let files: string[];
  try {
    files = dir === undefined ? defaultFeatureFiles() : featureFiles(dir);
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

/** `trellis map lint [dir]` and `trellis map drift --base <ref>`. */
export function mapCommand(): Command {
  const map = new Command("map").description("inspect the feature map of the verify skills");
  map
    .command("lint")
    .description(
      `validate feature-map files (default: ${DEFAULT_LOCATION}/*.md, without README.md)`,
    )
    .argument("[dir]", "directory whose *.md files (without README.md) are feature maps")
    .action((dir: string | undefined) => {
      process.exitCode = lintMaps(dir);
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
  return map;
}
