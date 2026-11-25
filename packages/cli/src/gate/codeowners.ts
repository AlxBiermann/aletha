import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import {
  CodeownersError,
  codeownersDifference,
  renderCodeowners,
  unownedProtectedFiles,
} from "@aletha/core";
import type { Policy } from "@aletha/core";
import { readPolicyFile, reportInvalidPolicy } from "../policy/index.ts";
import { displayName } from "./protected-paths.ts";

/** What follows `<file> ← <pattern>` on a hit line; Stage 0's `codeowners` check prints the same. */
const UNOWNED =
  "a case variant of a protected name inside agentPaths, unowned in CODEOWNERS; rename it to the pattern's case or move it out of agentPaths";

/**
 * The text of the file at `file`, or the line that says why it cannot be checked. Only a regular
 * file counts: GitHub reads a symlink's blob (its target path), not the file it points to.
 */
function regularFileText(file: string): { text: string } | { refusal: string } {
  try {
    if (!lstatSync(file).isFile()) {
      return { refusal: `${file} must be a regular file, not a symlink or directory` };
    }
    return { text: readFileSync(file, "utf8") };
  } catch (error) {
    return { refusal: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The files git would commit from the working directory (tracked plus untracked, minus ignored),
 * relative to it, or the line that says why git cannot list them.
 */
function treeFiles(): { files: string[] } | { refusal: string } {
  const result = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  // @types/node types both as strings, but they are null when git could not be spawned.
  const streams: { stdout: string | null; stderr: string | null } = result;
  if (result.status === 0) {
    return { files: (streams.stdout ?? "").split("\0").filter((name) => name !== "") };
  }
  const reason = result.error?.message ?? (streams.stderr ?? "").trim().split("\n")[0] ?? "";
  return { refusal: `cannot list the tree's files (${reason}); run it in the repository` };
}

/**
 * Whether the working directory's tree holds no unowned case variant of a protected name; prints
 * one line per such file, or the line that says why the tree cannot be listed.
 */
function treeIsOwned(policy: Policy): boolean {
  const tree = treeFiles();
  if ("refusal" in tree) {
    console.error(`codeowners: ${tree.refusal}`);
    return false;
  }
  const hits = unownedProtectedFiles(tree.files, policy);
  for (const { file, pattern } of hits) {
    console.error(`${displayName(file)} ← ${pattern}: ${UNOWNED}`);
  }
  return hits.length === 0;
}

/**
 * Whether `actual` differs from the `expected` rendering; prints where, and the command that
 * regenerates `file`.
 */
function differs(expected: string, actual: string, file: string, policyPath: string): boolean {
  const difference = codeownersDifference(expected, actual);
  if (difference === null) return false;
  console.error(
    `codeowners: ${file} differs from the rendering of ${policyPath} at line ${String(difference.line)}`,
  );
  const [expectedLine, foundLine] = [difference.expected, difference.actual].map((line) =>
    line === null ? "(end of file)" : JSON.stringify(line),
  );
  console.error(`  expected: ${String(expectedLine)}`);
  console.error(`  found:    ${String(foundLine)}`);
  console.error(`  fix: aletha gate codeowners --policy ${policyPath} > ${file}`);
  return true;
}

/**
 * Compares the regular file at `file` with the `expected` rendering, then looks in the working
 * directory's tree for files the rendering leaves unowned; returns the exit code.
 */
function checkFile(expected: string, file: string, policyPath: string, policy: Policy): number {
  const actual = regularFileText(file);
  if ("refusal" in actual) {
    console.error(`codeowners: ${actual.refusal}`);
    return 1;
  }
  if (differs(expected, actual.text, file, policyPath)) return 1;
  if (!treeIsOwned(policy)) return 1;
  console.log(`codeowners ok: ${file}`);
  return 0;
}

/**
 * `aletha gate codeowners`: prints the CODEOWNERS text that the policy at `policyPath` implies,
 * or with `check` compares the file at that path with it and refuses a tree that holds a case
 * variant of a protected name inside `agentPaths`; returns the exit code.
 */
export function runCodeowners(policyPath: string, check: string | undefined): number {
  const result = readPolicyFile(policyPath);
  if ("problems" in result) {
    reportInvalidPolicy(policyPath, result.problems);
    return 1;
  }
  let expected: string;
  try {
    expected = renderCodeowners(result.policy);
  } catch (error) {
    if (!(error instanceof CodeownersError)) throw error;
    console.error(`codeowners: cannot render ${policyPath}`);
    for (const issue of error.issues) console.error(`  ${issue}`);
    return 1;
  }
  if (check !== undefined) return checkFile(expected, check, policyPath, result.policy);
  process.stdout.write(expected);
  return 0;
}
