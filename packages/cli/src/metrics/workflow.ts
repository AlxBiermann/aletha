import { GateWorkflowError, METRICS_WORKFLOW_PATH, renderMetricsWorkflow } from "@aletha/core";
import { Command } from "commander";

interface WorkflowOptions {
  readonly cli: string;
  readonly install?: string;
}

/** Prints the daily metrics workflow; an input it refuses goes to stderr. Returns the exit code. */
function runWorkflow(options: WorkflowOptions): number {
  let text: string;
  try {
    text = renderMetricsWorkflow(options);
  } catch (error) {
    if (!(error instanceof GateWorkflowError)) throw error;
    for (const issue of error.issues) console.error(`metrics workflow: ${issue}`);
    return 1;
  }
  process.stdout.write(text);
  return 0;
}

/** `aletha metrics workflow --cli <command line> [--install <command>]`. */
export function workflowCommand(): Command {
  return new Command("workflow")
    .description(
      `print the daily GitHub Actions run that keeps the metrics of the default branch as CSV and JSON; save it as ${METRICS_WORKFLOW_PATH}`,
    )
    .requiredOption(
      "--cli <command line>",
      "how the default branch's checkout starts the aletha CLI, for example: npx aletha",
    )
    .option(
      "--install <command>",
      "installs the checkout's dependencies; must name --ignore-scripts (or --mode=skip-build)",
    )
    .action((options: WorkflowOptions) => {
      process.exitCode = runWorkflow(options);
    });
}
