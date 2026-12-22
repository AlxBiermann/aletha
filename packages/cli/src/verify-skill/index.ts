import { Command } from "commander";
import { cleanupCommand } from "./cleanup.ts";
import { doctorCommand } from "./doctor.ts";
import { driveCommand } from "./drive.ts";
import { hostCommand } from "./host.ts";
import { installCommand } from "./install.ts";
import { lintCommand } from "./lint.ts";
import { listCommand } from "./list.ts";
import { newCommand } from "./new.ts";

export { GENERATOR, TRACKED_SKILLS, installSkill, skillPath, skillTemplate } from "./install.ts";
export type { TemplateSkill, TrackedSkill } from "./install.ts";
// What an agent run of the factory shares with a run of a skill: the environment without tokens,
// and the clock its budget and its polls come from.
export { SYSTEM_CLOCK, settlesBefore } from "./process.ts";
export type { Clock } from "./process.ts";
export { runEnvironment } from "./run.ts";
// What the post-merge run of the factory drives.
export { driveOnce } from "./run-command.ts";
export { verifiedFeatures } from "./verified.ts";
// What `drive tty` identifies the processes of a terminal with.
export { processTable } from "./ps.ts";

/** `aletha verify …`: checks and runs a generated `verify-<app>` skill (V-1). */
export function verifyCommand(): Command {
  return new Command("verify")
    .description("check and run a generated verify-<app> skill; the verdict is the CLI's")
    .addCommand(cleanupCommand())
    .addCommand(doctorCommand())
    .addCommand(driveCommand())
    .addCommand(hostCommand(), { hidden: true })
    .addCommand(installCommand())
    .addCommand(lintCommand())
    .addCommand(listCommand())
    .addCommand(newCommand());
}
