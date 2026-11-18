import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PolicyError, parsePolicy } from "@trellis/core";
import type { Policy } from "@trellis/core";
import { Command } from "commander";

export const DEFAULT_POLICY_PATH = ".trellis/policy.json";

/**
 * Reads and validates the policy file at `path` (relative to the cwd). On failure, `problems` holds
 * the read or JSON error, or one `<key.path>: <message>` line per schema issue.
 */
export function readPolicyFile(path: string): { policy: Policy } | { problems: readonly string[] } {
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : String(error)] };
  }
  try {
    return { policy: parsePolicy(input) };
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error;
    return { problems: error.issues };
  }
}

/** Prints `policy invalid: <path>` and each problem, indented, to stderr. */
export function reportInvalidPolicy(path: string, problems: readonly string[]): void {
  console.error(`policy invalid: ${path}`);
  for (const problem of problems) console.error(`  ${problem}`);
}

/** `trellis policy check [path]`. */
export function policyCommand(): Command {
  const policy = new Command("policy").description("inspect .trellis/policy.json");
  policy
    .command("check")
    .description("validate the policy file against the schema")
    .argument("[path]", "policy file", DEFAULT_POLICY_PATH)
    .action((path: string) => {
      const result = readPolicyFile(path);
      if ("problems" in result) {
        reportInvalidPolicy(path, result.problems);
        process.exitCode = 1;
        return;
      }
      console.log(`policy ok: ${path}`);
    });
  return policy;
}
