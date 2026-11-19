import { readFileSync } from "node:fs";
import { CodeownersError, codeownersDifference, renderCodeowners } from "@trellis/core";
import { readPolicyFile, reportInvalidPolicy } from "../policy/index.ts";

/** Compares the file at `file` with the `expected` rendering; returns the exit code. */
function checkFile(expected: string, file: string, policyPath: string): number {
  let actual: string;
  try {
    actual = readFileSync(file, "utf8");
  } catch (error) {
    console.error(`codeowners: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const difference = codeownersDifference(expected, actual);
  if (difference === null) {
    console.log(`codeowners ok: ${file}`);
    return 0;
  }
  console.error(
    `codeowners: ${file} differs from the rendering of ${policyPath} at line ${String(difference.line)}`,
  );
  const [expectedLine, foundLine] = [difference.expected, difference.actual].map((line) =>
    line === null ? "(end of file)" : JSON.stringify(line),
  );
  console.error(`  expected: ${String(expectedLine)}`);
  console.error(`  found:    ${String(foundLine)}`);
  console.error(`  fix: trellis gate codeowners --policy ${policyPath} > ${file}`);
  return 1;
}

/**
 * `trellis gate codeowners`: prints the CODEOWNERS text that the policy at `policyPath` implies,
 * or with `check` compares the file at that path with it; returns the exit code.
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
  if (check !== undefined) return checkFile(expected, check, policyPath);
  process.stdout.write(expected);
  return 0;
}
