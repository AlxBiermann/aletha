import { Command } from "commander";
import { doctorCommand } from "./doctor.ts";
import { driveCommand } from "./drive.ts";
import { hostCommand } from "./host.ts";
import { lintCommand } from "./lint.ts";
import { listCommand } from "./list.ts";

/** `trellis verify …`: checks and runs a generated `verify-<app>` skill (V-1). */
export function verifyCommand(): Command {
  return new Command("verify")
    .description("check and run a generated verify-<app> skill; the verdict is the CLI's")
    .addCommand(doctorCommand())
    .addCommand(driveCommand())
    .addCommand(hostCommand(), { hidden: true })
    .addCommand(lintCommand())
    .addCommand(listCommand());
}
