import { DEFAULT_BASE, GATE_CONFIG_PATH } from "@aletha/core";
import { Command, InvalidArgumentError, Option } from "commander";
import { HARNESSES } from "./codecs.ts";
import type { Harness } from "./codecs.ts";
import { EDIT_BUDGET_SECONDS, EDIT_HARNESSES, editHook } from "./edit.ts";
import type { EditHarness } from "./edit.ts";
import { START_HARNESSES, startHook } from "./start.ts";
import type { StartHarness } from "./start.ts";
import { stopHook } from "./stop.ts";

// What `aletha usage record` reuses: the stop hook's recording of a session's token usage.
export { localUsagePath, recordUsage } from "./usage.ts";

/** All of stdin as text; none (a terminal) or a read error is empty input, read as `{}`. */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  try {
    let text = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) text += String(chunk);
    return text;
  } catch {
    return "";
  }
}

interface StopFlags {
  readonly harness: Harness;
  readonly config: string;
  readonly base?: string | undefined;
}

/**
 * `aletha hook stop --harness claude|omp|cursor|codex [--config <path>] [--base <ref>]`: the stop
 * gate a harness calls when a session wants to end. Exit 0; the verdict is on stdout in the
 * harness's format. A missing or unknown `--harness` is a usage error (exit 1): no verdict can be
 * rendered.
 */
export function hookCommand(): Command {
  const hook = new Command("hook").description(
    "adapters a coding harness calls at its hook points",
  );
  hook
    .command("stop")
    .description(
      "on a ticket branch, let the session end only on a green gate (gate run --changed); exit 0, the verdict on stdout",
    )
    .addOption(
      new Option("--harness <name>", "the harness calling the hook, which sets the JSON format")
        .choices(HARNESSES)
        .makeOptionMandatory(),
    )
    .option(
      "--config <path>",
      "gate config, relative to the work tree's top level",
      GATE_CONFIG_PATH,
    )
    .option(
      "--base <ref>",
      `the ref gate run --changed measures from (default: base of .aletha/policy.json, else ${DEFAULT_BASE})`,
    )
    .action(async ({ harness, config, base }: StopFlags) => {
      const stdin = await readStdin();
      const options = { harness, stdin, config, ...(base === undefined ? {} : { base }) };
      const { stdout, stderr } = await stopHook(options);
      process.stdout.write(stdout);
      process.stderr.write(stderr);
    });
  hook.addCommand(editCommand());
  hook.addCommand(startCommand());
  return hook;
}

interface EditFlags {
  readonly harness: EditHarness;
  readonly config: string;
  readonly budget: number;
}

/** `--budget` as whole seconds, at least 1. */
function budgetArg(value: string): number {
  if (/^[0-9]+$/.test(value) && Number(value) >= 1) return Number(value);
  throw new InvalidArgumentError("a whole number of seconds, at least 1");
}

/**
 * `aletha hook edit --harness claude|omp [--config <path>] [--budget <s>]`: format and lint
 * feedback a harness asks for after a tool edited files. Exit 0; the findings, if any, are on
 * stdout in the harness's format.
 */
function editCommand(): Command {
  return new Command("edit")
    .description(
      "after an edit, run the edit rows of the gate config over the edited files (gate run --edited); exit 0, the findings as context on stdout",
    )
    .addOption(
      new Option("--harness <name>", "the harness calling the hook, which sets the JSON format")
        .choices(EDIT_HARNESSES)
        .makeOptionMandatory(),
    )
    .option("--config <path>", "gate config, relative to the working directory", GATE_CONFIG_PATH)
    .option(
      "--budget <seconds>",
      `seconds the run may take (default: ${String(EDIT_BUDGET_SECONDS)})`,
      budgetArg,
      EDIT_BUDGET_SECONDS,
    )
    .action(async ({ harness, config, budget }: EditFlags) => {
      const stdin = await readStdin();
      const { stdout, stderr } = await editHook({ harness, stdin, config, budgetSeconds: budget });
      process.stdout.write(stdout);
      process.stderr.write(stderr);
    });
}

interface StartFlags {
  readonly harness: StartHarness;
}

/**
 * `aletha hook start --harness claude|omp`: records the work tree a session starts on, the first
 * start of a session id only, for the stop hook. Exit 0 with empty stdout; why nothing was
 * recorded, if so, on stderr.
 */
function startCommand(): Command {
  return new Command("start")
    .description(
      "when a session starts, record the fingerprint of the git work tree under .aletha/.cache/sessions/ (the first start of a session id wins); exit 0, nothing on stdout",
    )
    .addOption(
      new Option("--harness <name>", "the harness calling the hook, which sets the JSON format")
        .choices(START_HARNESSES)
        .makeOptionMandatory(),
    )
    .action(async ({ harness }: StartFlags) => {
      const { stderr } = startHook({ harness, stdin: await readStdin() });
      process.stderr.write(stderr);
    });
}
