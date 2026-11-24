import { Command } from "commander";
import { lintCommand } from "./lint.ts";

/** `trellis verify …`: checks a generated `verify-<app>` skill (V-1). */
export function verifyCommand(): Command {
  return new Command("verify")
    .description("check a generated verify-<app> skill")
    .addCommand(lintCommand());
}
