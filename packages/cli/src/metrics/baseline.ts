import { RatchetInputError, baselineViolations, parseBaseline } from "@aletha/core";
import type { LoggedCommit, ViolationCounts } from "@aletha/core";
import { readTreeFiles, readTreeTexts } from "./git.ts";
import type { TreeFile } from "./git.ts";

const BASELINE = ".aletha/baseline.json";
const MAX_BYTES = 16 * 1024 * 1024;
const BOUNDS = { fileBytes: MAX_BYTES, totalBytes: MAX_BYTES, files: 1 };

/** Unchanged: undefined. Removed or unreadable: null, so the previous value stops here. */
export function readBaselineChange(commit: LoggedCommit, cwd: string): number | null | undefined {
  if (commit.removedPaths.includes(BASELINE)) return null;
  // With log.showRoot=false, only the root tree tells whether the baseline was present.
  const hiddenRoot = commit.parent === null && commit.changedPaths.length === 0;
  if (
    !hiddenRoot &&
    !commit.changedPaths.includes(BASELINE) &&
    !commit.typeChangedPaths?.includes(BASELINE)
  ) {
    return undefined;
  }
  const counts = readCounts(readTreeFiles(commit.sha, cwd), cwd);
  return counts === null ? null : baselineViolations(counts);
}

/** Only a regular baseline blob up to 16 MiB can supply counts. Never follow a symlink. */
export function readCounts(files: readonly TreeFile[], cwd: string): ViolationCounts | null {
  const file = files.find(({ path }) => path === BASELINE);
  if (!file) return null;
  const text = readTreeTexts([file], [BASELINE], cwd, BOUNDS)[BASELINE];
  if (text === undefined) return null;
  try {
    return parseBaseline(JSON.parse(text)).counts;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RatchetInputError) return null;
    throw error;
  }
}
