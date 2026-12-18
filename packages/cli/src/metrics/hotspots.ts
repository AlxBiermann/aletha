import { MetricsError, hotspots, hotspotsCsv, hotspotsText, summarySpec } from "@aletha/core";
import { readCounts } from "./baseline.ts";
import {
  MetricsFailure,
  TREE_TEXT_BOUNDS,
  readFirstParentLog,
  readTreeFiles,
  readTreeTexts,
  resolveRef,
} from "./git.ts";

const COMMAND = "metrics hotspots";

/** The output formats of `metrics hotspots`. */
export const HOTSPOTS_FORMATS = ["text", "csv"] as const;

export interface HotspotsOptions {
  readonly ref: string;
  readonly until?: string;
  readonly window: string;
  readonly format: (typeof HOTSPOTS_FORMATS)[number];
}

/**
 * The output of `metrics hotspots` for the repository at `cwd`: checks `--until` and `--window`
 * as `metrics summary` does before reading git, then refuses like `metrics changes` (outside a
 * repository, shallow or partial clone, unknown ref). Reads git only, offline; runs nothing from
 * the repository.
 */
function render(options: HotspotsOptions, cwd: string): string {
  let window: { until: string; window: number };
  try {
    // The default `--until`: today in UTC.
    const until = options.until ?? new Date().toISOString().slice(0, 10);
    window = summarySpec({ until, window: options.window, days: 1, minSample: 1 });
  } catch (error) {
    if (!(error instanceof MetricsError)) throw error;
    throw new MetricsFailure([`${COMMAND}: ${error.message}`]);
  }
  const sha = resolveRef(COMMAND, options.ref, cwd);
  const files = readTreeFiles(sha, cwd);
  const result = hotspots({
    commits: readFirstParentLog(sha, cwd),
    files,
    counts: readCounts(files, cwd),
    readReviews: (paths) => readTreeTexts(files, paths, cwd, TREE_TEXT_BOUNDS),
    until: window.until,
    window: window.window,
  });
  return options.format === "csv" ? hotspotsCsv(result) : hotspotsText(result, sha);
}

/** `aletha metrics hotspots`: prints the rows; a refusal goes to stderr. Returns the exit code. */
export function runHotspots(options: HotspotsOptions, cwd = process.cwd()): number {
  try {
    process.stdout.write(render(options, cwd));
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
