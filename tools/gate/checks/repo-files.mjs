// Paths a harness or the filesystem treats differently from what the repo shows: Claude Code reads
// a `CLAUDE.md` instead of `AGENTS.md`; on a case-insensitive checkout (macOS) one of two paths
// that differ only by case overwrites the other, for example a protected file; and Node resolves
// packages from any `node_modules` directory, so a committed one (no `protectedPaths` pattern
// matches it, and `pnpm install` leaves unknown entries in place) would put PR code into the gate's
// tools, for example a transpiler dependency-cruiser loads at startup.
// The `repo-files` row of `.aletha/gate.json` runs this file of the judge (`$ALETHA_GATE_JUDGE`,
// #394), Stage 0's check before; it needs no `node_modules`, so CI's judging job runs it before
// it installs the judged tree. Usage: node tools/gate/checks/repo-files.mjs --root <dir>
import { posix } from "node:path";
import { checkRow, main } from "./tool.mjs";
import { committablePaths } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";

const NODE_MODULES_FIX = "delete it, or untrack it with git rm -r --cached";

/** Problems with a list of repo-relative paths; empty when the list is clean. */
export function repoFileProblems(paths) {
  const unique = [...new Set(paths)].sort();
  const problems = [];
  for (const path of unique) {
    if (posix.basename(path).toLowerCase() === "claude.md") {
      problems.push(`${path}: agent instructions file read instead of AGENTS.md`);
    }
    if (path.split("/").some((segment) => segment.toLowerCase() === "node_modules")) {
      problems.push(`${path}: a node_modules path git lists; ${NODE_MODULES_FIX}`);
    }
  }
  const byFolded = new Map();
  for (const path of unique) {
    const key = path.toLowerCase();
    byFolded.set(key, [...(byFolded.get(key) ?? []), path]);
  }
  for (const group of byFolded.values()) {
    if (group.length > 1) problems.push(`paths differ only by case: ${group.join(", ")}`);
  }
  return problems;
}

export function check(root = ROOT) {
  const paths = committablePaths(root);
  const problems = repoFileProblems(paths);
  return problems.length === 0
    ? { status: "pass", output: `${paths.length} paths ok` }
    : { status: "fail", output: problems.join("\n") };
}

if (import.meta.main) main("repo-files.mjs", checkRow(check));
