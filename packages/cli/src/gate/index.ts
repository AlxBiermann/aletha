import { Command } from "commander";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { addBoundariesCommand } from "./boundaries.ts";
import { runCodeowners } from "./codeowners.ts";
import { checkProtectedPaths } from "./protected-paths.ts";
import { addPublishCommand } from "./publish.ts";
import { addRunCommand } from "./run.ts";
import { addWorkflowCommand } from "./workflow.ts";

export { GateRefusal, readGateConfig } from "./run-config.ts";
export { runGate } from "./run.ts";

/**
 * `aletha gate protected-paths --files-from <file> [-z] [--policy <path>]`,
 * `aletha gate codeowners [--policy <path>] [--check <file>]`, `aletha gate boundaries …`
 * (`boundaries.ts`) and
 * `aletha gate run [--config <path>] [--root <dir>] [--only a,b] …` (defined in `run.ts`).
 */
export function gateCommand(): Command {
  const gate = new Command("gate").description("deterministic checks that decide a merge");
  gate
    .command("protected-paths")
    .description(
      "fail when a listed file matches protectedPaths or lies outside agentPaths of the policy (needs a human merge)",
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
  gate
    .command("codeowners")
    .description("print the CODEOWNERS file the policy implies (codeOwner, agentPaths)")
    .option("--policy <path>", "policy file", DEFAULT_POLICY_PATH)
    .option(
      "--check <file>",
      "instead, fail naming the first line where the regular file <file> differs from it, or each file of the git work tree that is a case variant of a protected name inside agentPaths",
    )
    .action(({ policy, check }: { policy: string; check?: string | undefined }) => {
      process.exitCode = runCodeowners(policy, check);
    });
  addBoundariesCommand(gate);
  addRunCommand(gate);
  addWorkflowCommand(gate);
  addPublishCommand(gate);
  return gate;
}
