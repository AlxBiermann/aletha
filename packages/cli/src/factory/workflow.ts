// `aletha factory workflow <name>`: prints the GitHub Actions file that runs an automation
// (docs/architecture/factory.md, "The workflows"). Reads and writes no file.
import {
  FACTORY_WORKFLOWS,
  GateWorkflowError,
  isFactoryWorkflow,
  renderFactoryWorkflow,
} from "@aletha/core";
import type { FactoryWorkflow, FactoryWorkflowOptions } from "@aletha/core";
import { Command, InvalidArgumentError } from "commander";

const NAMES = Object.keys(FACTORY_WORKFLOWS).join(", ");

function nameArg(value: string): FactoryWorkflow {
  if (isFactoryWorkflow(value)) return value;
  throw new InvalidArgumentError(`one of ${NAMES}`);
}

function runWorkflow(name: FactoryWorkflow, options: FactoryWorkflowOptions): number {
  let text: string;
  try {
    text = renderFactoryWorkflow(name, options);
  } catch (error) {
    if (!(error instanceof GateWorkflowError)) throw error;
    for (const issue of error.issues) console.error(`factory workflow: ${issue}`);
    return 1;
  }
  process.stdout.write(text);
  return 0;
}

export function workflowCommand(): Command {
  return new Command("workflow")
    .description(
      "print the GitHub Actions file that runs an automation; save it as .github/workflows/aletha-factory-<name>.yml",
    )
    .argument("<name>", `the automation: ${NAMES}`, nameArg)
    .requiredOption(
      "--cli <command line>",
      "how the default branch's checkout starts the aletha CLI, for example: npx aletha",
    )
    .option(
      "--install <command>",
      "installs the checkout's dependencies; must name --ignore-scripts (or --mode=skip-build)",
    )
    .option(
      "--app-install <command>",
      "revert only: installs what the app and its browser need, in the job without a secret (default: --install)",
    )
    .option("--app-id-var <name>", "the variable that holds the client ID of your own GitHub App")
    .option("--app-key-secret <name>", "the secret that holds that App's private key")
    .action((name: FactoryWorkflow, options: FactoryWorkflowOptions) => {
      process.exitCode = runWorkflow(name, options);
    });
}
