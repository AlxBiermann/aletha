import { Command } from "commander";
import { timeoutOption, verifyRun } from "./run-command.ts";
import type { RunOptions } from "./run-command.ts";
import { targetOptions } from "./target.ts";

/** `trellis verify drive <feature>`: doctor, launch, the feature's driver, stop; the CLI's verdict. */
export function driveCommand(): Command {
  const command = new Command("drive")
    .description(
      "drive one feature of a verify skill: doctor, launch, its driver, stop; the last line is `verify drive <feature>: ok` or `verify drive <feature>: failed`",
    )
    .argument("<feature>", "the feature id: its map is features/<id>.md");
  return timeoutOption(targetOptions(command)).action(
    async (feature: string, options: RunOptions) => {
      process.exitCode = await verifyRun("drive", feature, options);
    },
  );
}
