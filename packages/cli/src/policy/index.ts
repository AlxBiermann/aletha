import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PolicyError, parsePolicy } from "@trellis/core";
import { Command } from "commander";

const DEFAULT_POLICY_PATH = ".trellis/policy.json";

/** Reads and validates the policy file at `path` (relative to the cwd); returns the exit code. */
function checkPolicy(path: string): number {
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch (error) {
    console.error(`policy invalid: ${path}`);
    console.error(`  ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  try {
    parsePolicy(input);
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error;
    console.error(`policy invalid: ${path}`);
    for (const issue of error.issues) console.error(`  ${issue}`);
    return 1;
  }
  console.log(`policy ok: ${path}`);
  return 0;
}

/** `trellis policy check [path]`. */
export function policyCommand(): Command {
  const policy = new Command("policy").description("inspect .trellis/policy.json");
  policy
    .command("check")
    .description("validate the policy file against the schema")
    .argument("[path]", "policy file", DEFAULT_POLICY_PATH)
    .action((path: string) => {
      process.exitCode = checkPolicy(path);
    });
  return policy;
}
