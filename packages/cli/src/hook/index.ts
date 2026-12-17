import { constants } from "node:buffer";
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
  const input = process.stdin;
  if (input.isTTY) return "";
  input.setEncoding("utf8");
  let text = "";
  try {
    for await (const chunk of input) {
      const part = String(chunk);
      if (text.length + part.length > constants.MAX_STRING_LENGTH) return "";
      text += part;
    }
  } catch (error) {
    // The iterator can report a premature close even when the stream emitted no error.
    if (error !== null && error === input.errored) return "";
    if (error instanceof Error && "code" in error && error.code === "ERR_STREAM_PREMATURE_CLOSE") {
      return "";
    }
    throw error;
  }
  return text;
}

interface StopFlags {
  readonly harness: Harness;
  readonly config: string;
  readonly base?: string | undefined;
  readonly local?: true | undefined;
}

/**
 * `--local`: for a hook in the harness's user-level files, which runs in every session on the
 * machine (docs/architecture/local-mode.md). Excludes `--config`: the local folder's
 * `.aletha/gate.json` is read.
 */
function localOption(): Option {
  return new Option(
    "--local",
    "gate only a repository whose Aletha files are in its local folder (aletha local path), reading and writing them there; say nothing in any other session",
  ).conflicts("config");
}

/**
 * `aletha hook stop --harness claude|omp|cursor|codex [--config <path>] [--base <ref>] [--local]`:
 * the stop gate a harness calls when a session wants to end. Exit 0; the verdict is on stdout in
 * the harness's format. A missing or unknown `--harness` is a usage error (exit 1): no verdict can
 * be rendered.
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
    .addOption(localOption())
    .action(async ({ harness, config, base, local }: StopFlags) => {
      const stdin = await readStdin();
      const options = {
        harness,
        stdin,
        config,
        ...(base === undefined ? {} : { base }),
        ...(local === undefined ? {} : { local }),
      };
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
  readonly local?: true | undefined;
}

/** `--budget` as whole seconds, at least 1. */
function budgetArg(value: string): number {
  if (/^[0-9]+$/.test(value) && Number(value) >= 1) return Number(value);
  throw new InvalidArgumentError("a whole number of seconds, at least 1");
}

/**
 * `aletha hook edit --harness claude|omp [--config <path>] [--budget <s>] [--local]`: format and
 * lint feedback a harness asks for after a tool edited files. Exit 0; the findings, if any, are on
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
    .addOption(localOption())
    .action(async ({ harness, config, budget, local }: EditFlags) => {
      const stdin = await readStdin();
      const options = { harness, stdin, config, budgetSeconds: budget };
      const { stdout, stderr } = await editHook(
        local === undefined ? options : { ...options, local },
      );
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
