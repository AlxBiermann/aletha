import { GateWorkflowError, renderGateWorkflow } from "@aletha/core";
import type { Command } from "commander";

/**
 * `aletha gate workflow`: prints the pull-request workflow for a repository that starts the CLI
 * with `cli` and installs a checkout with `install`; returns the exit code.
 */
function runWorkflow(cli: string, install: string | undefined): number {
  let text: string;
  try {
    text = renderGateWorkflow({ cli, install });
  } catch (error) {
    if (!(error instanceof GateWorkflowError)) throw error;
    for (const issue of error.issues) console.error(`gate workflow: ${issue}`);
    return 1;
  }
  process.stdout.write(text);
  return 0;
}

/** Adds `workflow --cli <command line> [--install <command>]` to the `gate` command. */
export function addWorkflowCommand(gate: Command): void {
  gate
    .command("workflow")
    .description(
      "print the pull-request workflow that judges with the default branch's gate and publishes the check runs",
    )
    .requiredOption(
      "--cli <command line>",
      "how the default branch's checkout starts the aletha CLI, for example: node tools/vendor/aletha.mjs",
    )
    .option(
      "--install <command>",
      "installs a checkout's dependencies; must name --ignore-scripts (or --mode=skip-build); run in base/ and in pr/",
    )
    .action(({ cli, install }: { cli: string; install?: string | undefined }) => {
      process.exitCode = runWorkflow(cli, install);
    });
}
