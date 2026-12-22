import { AUTOMATIONS_PATH, AUTOMATION_NAMES, DEFAULT_API_URL, isIsoDate } from "@aletha/core";
import type { AgentAutomation } from "@aletha/core";
import { Command, InvalidArgumentError, Option } from "commander";
import { runAdmit, runSettle } from "./admit.ts";
import type { AdmitOptions, SettleOptions } from "./admit.ts";
import { runBudget } from "./budget.ts";
import { runCheck } from "./check.ts";
import { agentAutomationArg, defaultContext, reported } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { LOG_FORMATS, runLog } from "./log.ts";
import type { LogOptions } from "./log.ts";
import { runRun } from "./run.ts";
import type { RunOptions } from "./run.ts";

/** Runs `command` in this process's context and sets the exit code. */
async function act(command: (context: FactoryContext) => number | Promise<number>): Promise<void> {
  const context = defaultContext();
  process.exitCode = await reported(context, () => command(context));
}

function dayArg(value: string): string {
  if (isIsoDate(value)) return value;
  throw new InvalidArgumentError("a day, YYYY-MM-DD (UTC)");
}

function subjectArg(value: string): string {
  if (/^(?:#[1-9][0-9]*|[0-9a-f]{40})$/.test(value)) return value;
  throw new InvalidArgumentError("#<number> of an issue or pull request, or a full commit id");
}

/** A command on one agent run: `<automation> --subject <s>`. */
function agentRunCommand(name: string, description: string): Command {
  return new Command(name)
    .description(description)
    .argument("<automation>", "the automation the agent works for", agentAutomationArg)
    .requiredOption("--subject <subject>", "#<number> or a full commit id", subjectArg);
}

function remoteOptions(command: Command): Command {
  return command
    .option("--repo <owner/name>", "the repository (default: GITHUB_REPOSITORY, else board.repo)")
    .option("--api-url <url>", `REST API base (default: GITHUB_API_URL, else ${DEFAULT_API_URL})`);
}

function agentCommands(): Command[] {
  const admit = remoteOptions(
    agentRunCommand(
      "admit",
      "before an agent run, in a job with a token: check switch and budget and record the run; exit 1 when it may not start",
    ),
  ).action((name: AgentAutomation, options: AdmitOptions) =>
    act((context) => runAdmit(name, options, context)),
  );
  const run = agentRunCommand(
    "run",
    "run the agent of .aletha/automations.json on a new branch, in a job without a token, and judge the branch; exit 1 when it fails",
  )
    .requiredOption("--brief <file>", "what the agent gets on stdin")
    .requiredOption("--result <file>", "where the result is written as JSON")
    .option("--log <file>", "where the agent's output goes (default: nowhere)")
    .action((name: AgentAutomation, options: RunOptions) =>
      act((context) => runRun(name, options, context)),
    );
  const settle = remoteOptions(
    agentRunCommand(
      "settle",
      "after an agent run, in a job with a token: record its outcome and its tokens",
    ),
  )
    .requiredOption("--result <file>", "the result file of factory run; it may be missing")
    .action((name: AgentAutomation, options: SettleOptions) =>
      act((context) => runSettle(name, options, context)),
    );
  return [admit, run, settle];
}

function checkCommand(): Command {
  return new Command("check")
    .description("print which automations are on, or each problem of the automations file")
    .argument("[path]", `automations file (default: ${AUTOMATIONS_PATH})`)
    .action((path: string | undefined) => act((context) => runCheck(path, context)));
}

function logCommand(): Command {
  return new Command("log")
    .description("print the audit log from the local clone; offline")
    .option("--since <date>", "from this UTC day on", dayArg)
    .addOption(new Option("--automation <name>", "of one automation").choices(AUTOMATION_NAMES))
    .addOption(
      new Option("--format <format>", "output format").choices(LOG_FORMATS).default("text"),
    )
    .action((options: LogOptions) => act((context) => runLog(options, context)));
}

function budgetCommand(): Command {
  return new Command("budget")
    .description("print the tokens each automation used on a day and what is left; offline")
    .option("--on <date>", "the UTC day (default: today)", dayArg)
    .action(({ on }: { on?: string }) => act((context) => runBudget(on, context)));
}

/** `aletha factory …`: what the automations of the factory share (docs/architecture/factory.md). */
export function factoryCommand(): Command {
  const factory = new Command("factory").description(
    "automations that act on the repository: switches, audit log, token budget, agent runs",
  );
  for (const command of [checkCommand(), logCommand(), budgetCommand(), ...agentCommands()]) {
    factory.addCommand(command);
  }
  return factory;
}
