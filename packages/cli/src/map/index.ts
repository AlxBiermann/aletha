import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { lintFeatureMap } from "@trellis/core";
import { Command } from "commander";

const SKILLS_DIR = ".agents/skills";
const DEFAULT_LOCATION = `${SKILLS_DIR}/verify-*/features`;

/** Every `*.md` file in `dir` except `README.md`, sorted. */
function featureFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md") && e.name !== "README.md")
    .map((e) => join(dir, e.name))
    .sort();
}

/** Feature-map files of every `verify-*` skill under `.agents/skills/` in the cwd. */
function defaultFeatureFiles(): string[] {
  if (!existsSync(SKILLS_DIR)) return [];
  return readdirSync(SKILLS_DIR)
    .filter((name) => name.startsWith("verify-"))
    .sort()
    .map((name) => join(SKILLS_DIR, name, "features"))
    .filter((dir) => existsSync(dir))
    .flatMap(featureFiles);
}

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

/** `trellis map lint [dir]`. */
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
  return map;
}
