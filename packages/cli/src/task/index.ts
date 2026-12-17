import { TASK_PRIORITIES, TASK_SIZES, TASK_STATUSES } from "@aletha/core";
import { Command } from "commander";
import { runBlock, runList, runNew, runSet, runShow } from "./commands.ts";
import type { FieldOptions, NewOptions } from "./commands.ts";
import { runNext, runStart } from "./start.ts";
import { runDone } from "./done.ts";
import { addPrCommand } from "./pr.ts";

const PRIORITY_HELP = `one of ${TASK_PRIORITIES.join(", ")}`;
const SIZE_HELP = `one of ${TASK_SIZES.join(", ")}`;
const SET_STATUS_HELP =
  "Backlog or Ready (Ready is linted; In progress and Done are set by aletha task start and done)";

/** `aletha task new|list|show|set|next|start|block|done|pr`: the tasks of the local tracker. */
export function taskCommand(): Command {
  const task = new Command("task").description(
    "requirements and tasks of the local tracker (.aletha/tasks/ in the local folder)",
  );
  task
    .command("new")
    .description("file a task from a markdown file (first line # <title>); prints its number #<N>")
    .argument(
      "<file>",
      "the task file: title line, then Goal, Proof criteria, Scope, Blocked by, Playbook",
    )
    .option("--status <status>", `${SET_STATUS_HELP}; default Backlog, a requirement to slice`)
    .option("--priority <priority>", PRIORITY_HELP)
    .option("--size <size>", SIZE_HELP)
    .option("--parent <N>", "the task this one was sliced from")
    .action((file: string, options: NewOptions) => {
      process.exitCode = runNew(file, options);
    });
  task
    .command("list")
    .description("one line per task: #<N>, status, priority, size, title")
    .option("--status <status>", `only tasks with this status: ${TASK_STATUSES.join(", ")}`)
    .action((options: { status?: string }) => {
      process.exitCode = runList(options);
    });
  task
    .command("show")
    .description("a task's fields, the path of its file, and its body")
    .argument("<N>", "task number")
    .action((n: string) => {
      process.exitCode = runShow(n);
    });
  task
    .command("set")
    .description("change a task's status, priority or size")
    .argument("<N>", "task number")
    .option("--status <status>", SET_STATUS_HELP)
    .option("--priority <priority>", PRIORITY_HELP)
    .option("--size <size>", SIZE_HELP)
    .action((n: string, options: FieldOptions) => {
      process.exitCode = runSet(n, options);
    });
  addWorkflow(task);
  addPrCommand(task);
  return task;
}

function addWorkflow(task: Command): void {
  task
    .command("next")
    .description("what to do now: continue, start or groom a task; then the tasks waiting for you")
    .action(() => {
      process.exitCode = runNext();
    });
  task
    .command("start")
    .description("start a Ready task or resume work on its recorded branch")
    .argument("<N>", "task number")
    .action((n: string) => {
      process.exitCode = runStart(n);
    });
  task
    .command("block")
    .description("hand a task to a human until task set <N> --status Ready")
    .argument("<N>", "task number")
    .argument("<question>", "one non-blank line asking for the decision")
    .action((n: string, question: string) => {
      process.exitCode = runBlock(n, question);
    });
  task
    .command("done")
    .description("re-run every proof and the whole gate before marking the local task Done")
    .option("--criteria-changed <reason>", "record what changed in the proof criteria and why")
    .action(async ({ criteriaChanged }: { criteriaChanged?: string }) => {
      process.exitCode = await runDone(criteriaChanged);
    });
}
