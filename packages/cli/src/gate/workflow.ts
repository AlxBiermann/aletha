import { readdirSync, statSync } from "node:fs";
import {
  GateWorkflowError,
  NO_MANIFEST_PROBLEM,
  detectRepo,
  renderGateWorkflow,
} from "@aletha/core";
import type { Command } from "commander";

/** What `--root` gives the renderer: the build tools its names show, and those names. */
interface RootFacts {
  readonly buildTools: readonly string[];
  readonly rootEntries: readonly string[];
}

/**
 * Stands in for a root's `package.json` when the listing has one: the detection then judges the
 * build tools as for a root with a manifest (rival lockfiles are listed, not refused) and, with a
 * package manager named and nothing else, no JavaScript value. Nothing is read.
 */
const MANIFEST_PRESENT = { json: { packageManager: "npm" } };

/**
 * The build tools the detection of `aletha init` finds from the names in `root`, and the names;
 * a problem when `root` is no directory or the detection refuses its build tools. A root without
 * a build tool has none: the detection's "no manifest" is no refusal here. A tool whose lockfile
 * has a rival is left out, as `init` leaves out its gate row: the stale lockfile's install would
 * fail the job before the gate runs.
 */
function readRoot(root: string): RootFacts | { readonly problem: string } {
  if (statSync(root, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return { problem: `--root: ${root} is not a directory` };
  }
  const rootEntries = readdirSync(root);
  const packageJson = rootEntries.includes("package.json") ? MANIFEST_PRESENT : null;
  const result = detectRepo({ entries: rootEntries, workflows: [], packageJson });
  if ("detection" in result) {
    const buildTools = result.detection.buildTools.flatMap(({ value, rival }) =>
      rival ? [] : [value],
    );
    return { buildTools, rootEntries };
  }
  const problem = result.problems.find((line) => line !== NO_MANIFEST_PROBLEM);
  return problem === undefined ? { buildTools: [], rootEntries } : { problem };
}

/**
 * `aletha gate workflow`: prints the pull-request workflow for a repository that starts the CLI
 * with `cli`, installs a checkout with `install`, installs the browser of its proofs with
 * `browsers` and has the build tools of `root`; returns the exit code.
 */
function runWorkflow({ cli, install, browsers, root }: WorkflowOptions): number {
  const facts = root === undefined ? { buildTools: [], rootEntries: [] } : readRoot(root);
  if ("problem" in facts) {
    console.error(`gate workflow: ${facts.problem}`);
    return 1;
  }
  let text: string;
  try {
    text = renderGateWorkflow({ cli, install, browsers, ...facts });
  } catch (error) {
    if (!(error instanceof GateWorkflowError)) throw error;
    for (const issue of error.issues) console.error(`gate workflow: ${issue}`);
    return 1;
  }
  process.stdout.write(text);
  return 0;
}

interface WorkflowOptions {
  cli: string;
  install?: string | undefined;
  browsers?: string | undefined;
  root?: string | undefined;
}

/** Adds `workflow --cli <command line> [--install <command>] [--browsers <command>] [--root <dir>]` to `gate`. */
export function addWorkflowCommand(gate: Command): void {
  gate
    .command("workflow")
    .description(
      "print the pull-request workflow that judges with the default branch's gate, publishes the check runs, runs the proofs again and links their page",
    )
    .requiredOption(
      "--cli <command line>",
      "how the default branch's checkout starts the aletha CLI, for example: node tools/vendor/aletha.mjs",
    )
    .option(
      "--install <command>",
      "installs a checkout's dependencies; must name --ignore-scripts (or --mode=skip-build); run in base/ and in pr/",
    )
    .option(
      "--browsers <command>",
      "installs the browser the ticket's proofs drive, in pr/ before they run again, for example: npx playwright install --with-deps --only-shell chromium",
    )
    .option(
      "--root <dir>",
      "the repository's root: the jobs that read the pull request set up and install the toolchains of the build tools its names show",
    )
    .action((options: WorkflowOptions) => {
      process.exitCode = runWorkflow(options);
    });
}
