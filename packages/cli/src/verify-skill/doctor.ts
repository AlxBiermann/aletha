import { Command } from "commander";
import { timeoutOption, verifyRun } from "./run-command.ts";
import type { RunOptions } from "./run-command.ts";
import { targetOptions } from "./target.ts";

/** `trellis verify doctor`: lint, imports and exports, then the skill's read-only `doctor(ctx)`. */
export function doctorCommand(): Command {
  const command = new Command("doctor").description(
    "check that a verify skill can run here: verify lint, the exports of app.mjs and the drivers, then the skill's doctor(ctx)",
  );
  return timeoutOption(targetOptions(command)).action(async (options: RunOptions) => {
    process.exitCode = await verifyRun("doctor", null, options);
  });
}
