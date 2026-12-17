import { readFileSync } from "node:fs";
import { humanMergeFiles } from "@aletha/core";
import type { ProtectedFile } from "@aletha/core";
import { readPolicyFile, reportInvalidPolicy } from "../policy/index.ts";

// Output and exit codes equal Stage 0's `tools/gate/checks/protected-paths.mjs`:
// `.github/workflows/protected-paths.yml` accepts exactly these two result shapes. The list
// parsing and the name display below are Stage 0's too; fixtures/protected-paths/lists.json pins
// both implementations. Stage 0 decides with the same rule (its `humanMergeFiles`, #128);
// fixtures/protected-paths/agent-paths.json pins both verdicts.
const HITS_HEADER = "protected paths touched; this change needs a human merge:";
const NUL_IN_LINES = "the list holds a NUL byte; pass -z to read it NUL-separated";

/**
 * The paths in a `--files-from` list. Line mode: one per line, trimmed, blank lines skipped; a NUL
 * byte throws, since such a list is NUL-separated and would be read as one name. NUL mode (`-z`):
 * NUL-separated records taken verbatim; only an empty last record is dropped, so a list ending in
 * NUL and one without the final NUL give the same paths.
 */
export function parseFileList(text: string, nul: boolean): string[] {
  if (!nul) {
    if (text.includes("\0")) throw new Error(NUL_IN_LINES);
    return text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  }
  const records = text.split("\0");
  if (records.at(-1) === "") records.pop();
  return records;
}

/** C0 controls, DEL, C1 controls, and the Unicode line and paragraph separators. */
function isControl(codePoint: number): boolean {
  return (
    codePoint < 0x20 ||
    (codePoint >= 0x7f && codePoint <= 0x9f) ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
  );
}

function needsQuotes(file: string): boolean {
  if (file === "" || file.startsWith('"') || file.includes("←") || file.trim() !== file)
    return true;
  for (const char of file) {
    if (isControl(char.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

/**
 * A file name as printed on a hit line, so each hit stays one unambiguous line: JSON-quoted (with
 * DEL, C1 controls, U+2028 and U+2029 escaped too) when the name is empty, contains a control
 * character or `←`, starts with `"`, or starts or ends with whitespace; otherwise as is.
 */
export function displayName(file: string): string {
  if (!needsQuotes(file)) return file;
  let quoted = "";
  for (const char of JSON.stringify(file)) {
    const codePoint = char.codePointAt(0) ?? 0;
    quoted += isControl(codePoint) ? `\\u${codePoint.toString(16).padStart(4, "0")}` : char;
  }
  return quoted;
}

function printHits(hits: readonly ProtectedFile[]): void {
  console.log(HITS_HEADER);
  for (const { file, pattern } of hits) console.log(`${displayName(file)} ← ${pattern}`);
}

/**
 * Checks the paths listed in `filesFrom` (see `parseFileList`; `nul` for `-z`) against the policy
 * at `policyPath` with `humanMergeFiles`: protected paths, and paths outside `agentPaths` when the
 * policy has them; returns the exit code.
 */
export function checkProtectedPaths(filesFrom: string, policyPath: string, nul: boolean): number {
  let files: string[];
  try {
    files = parseFileList(readFileSync(filesFrom, "utf8"), nul);
  } catch (error) {
    console.error(`protected-paths: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const result = readPolicyFile(policyPath);
  if ("problems" in result) {
    reportInvalidPolicy(policyPath, result.problems);
    return 1;
  }
  const hits = humanMergeFiles(files, result.policy);
  if (hits.length === 0) {
    console.log(`no protected paths touched (${String(files.length)} files checked)`);
    return 0;
  }
  printHits(hits);
  return 1;
}
