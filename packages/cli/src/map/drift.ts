import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { findFeatureMapDrift, readFeatureMapCovers } from "@trellis/core";
import type { FeatureMapCoverage } from "@trellis/core";
import { defaultFeatureFiles } from "./files.ts";

const FIX = "fix: update the map, drive the feature again, set `last_verified`";

class DriftError extends Error {}

/** Runs git in `cwd`; returns stdout or throws a `DriftError` with git's message. */
function git(args: readonly string[], cwd?: string): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) throw new DriftError(`cannot run git: ${result.error.message}`);
  if (result.status !== 0) {
    throw new DriftError(`\`git ${args.join(" ")}\` failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

/** The `covers` of every feature-map file of the repo at `root`; unreadable covers throw. */
function readCoverage(root: string): FeatureMapCoverage[] {
  return defaultFeatureFiles(root).map((file) => {
    const result = readFeatureMapCovers(readFileSync(join(root, file), "utf8"));
    if (result.ok) return { file, covers: result.covers };
    const findings = result.findings.map((f) => `\n  ${file}:${String(f.line)} ${f.message}`);
    throw new DriftError(
      `cannot read covers of ${file}; run \`trellis map lint\`${findings.join("")}`,
    );
  });
}

/**
 * Reports feature-map files whose covered paths changed since `base` (`git diff base...HEAD`)
 * while the map file itself did not; returns the exit code.
 */
export function driftMaps(base: string): number {
  try {
    const root = git(["rev-parse", "--show-toplevel"]).trim();
    const changed = git(["diff", "--name-only", "--no-renames", "-z", `${base}...HEAD`, "--"], root)
      .split("\0")
      .filter((path) => path !== "");
    const maps = readCoverage(root);
    const drift = findFeatureMapDrift(maps, changed, (path, glob) => posix.matchesGlob(path, glob));
    if (drift.length === 0) {
      console.log(
        `map drift ok: ${String(maps.length)} map file(s), ${String(changed.length)} changed file(s) since ${base}`,
      );
      return 0;
    }
    for (const { file, paths } of drift) {
      console.error(`${file}: covered files changed since ${base}, the map did not`);
      for (const path of paths) console.error(`  ${path}`);
      console.error(`  ${FIX}`);
    }
    console.error(
      `map drift: ${String(drift.length)} of ${String(maps.length)} map file(s) drifted`,
    );
    return 1;
  } catch (error) {
    if (!(error instanceof DriftError)) throw error;
    console.error(`map drift: ${error.message}`);
    return 1;
  }
}
