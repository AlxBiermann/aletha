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
