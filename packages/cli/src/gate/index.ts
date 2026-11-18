import { Command } from "commander";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { checkProtectedPaths } from "./protected-paths.ts";

/** `trellis gate protected-paths --files-from <file> [-z] [--policy <path>]`. */
export function gateCommand(): Command {
  const gate = new Command("gate").description("deterministic checks that decide a merge");
  gate
    .command("protected-paths")
    .description(
      "fail when a listed file matches protectedPaths of the policy (needs a human merge)",
    )
    .requiredOption(
      "--files-from <file>",
      "file listing repo-relative paths, one per line (trimmed, blank lines skipped)",
    )
    .option("-z", "the list is NUL-separated; each name is taken verbatim")
    .option("--policy <path>", "policy file", DEFAULT_POLICY_PATH)
    .action(
      ({ filesFrom, policy, z }: { filesFrom: string; policy: string; z?: true | undefined }) => {
        process.exitCode = checkProtectedPaths(filesFrom, policy, z === true);
      },
    );
  return gate;
}
