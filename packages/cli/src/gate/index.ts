import { Command } from "commander";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { checkProtectedPaths } from "./protected-paths.ts";

/** `trellis gate protected-paths --files-from <file> [--policy <path>]`. */
export function gateCommand(): Command {
  const gate = new Command("gate").description("deterministic checks that decide a merge");
  gate
    .command("protected-paths")
    .description(
      "fail when a listed file matches protectedPaths of the policy (needs a human merge)",
    )
    .requiredOption("--files-from <file>", "file listing one repo-relative path per line")
    .option("--policy <path>", "policy file", DEFAULT_POLICY_PATH)
    .action(({ filesFrom, policy }: { filesFrom: string; policy: string }) => {
      process.exitCode = checkProtectedPaths(filesFrom, policy);
    });
  return gate;
}
