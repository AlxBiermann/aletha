import { readFileSync } from "node:fs";
import { protectedFiles } from "@trellis/core";
import { readPolicyFile, reportInvalidPolicy } from "../policy/index.ts";

// Output and exit codes equal Stage 0's `tools/gate/checks/protected-paths.mjs`:
// `.github/workflows/protected-paths.yml` accepts exactly these two result shapes.
const HITS_HEADER = "protected paths touched; this change needs a human merge:";

/**
 * Checks the paths listed in `filesFrom` (one per line, trimmed, blank lines ignored) against
 * `protectedPaths` of the policy at `policyPath`; returns the exit code.
 */
export function checkProtectedPaths(filesFrom: string, policyPath: string): number {
  let files: string[];
  try {
    files = readFileSync(filesFrom, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch (error) {
    console.error(`protected-paths: cannot read ${filesFrom}`);
    console.error(`  ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const result = readPolicyFile(policyPath);
  if ("problems" in result) {
    reportInvalidPolicy(policyPath, result.problems);
    return 1;
  }
  const hits = protectedFiles(files, result.policy.protectedPaths);
  if (hits.length === 0) {
    console.log(`no protected paths touched (${String(files.length)} files checked)`);
    return 0;
  }
  console.log(HITS_HEADER);
  for (const { file, pattern } of hits) console.log(`${file} ← ${pattern}`);
  return 1;
}
