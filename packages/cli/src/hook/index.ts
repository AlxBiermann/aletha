import { DEFAULT_BASE, GATE_CONFIG_PATH } from "@trellis/core";
import { Command, Option } from "commander";
import { HARNESSES } from "./codecs.ts";
import type { Harness } from "./codecs.ts";
import { stopHook } from "./stop.ts";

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
 * `trellis hook stop --harness claude|omp|cursor|codex [--config <path>] [--base <ref>]`: the stop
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
    .option("--base <ref>", `the ref gate run --changed measures from (default: ${DEFAULT_BASE})`)
    .action(async ({ harness, config, base }: StopFlags) => {
      const stdin = await readStdin();
      const options = { harness, stdin, config, ...(base === undefined ? {} : { base }) };
      const { stdout, stderr } = await stopHook(options);
      process.stdout.write(stdout);
      process.stderr.write(stderr);
    });
  return hook;
}
