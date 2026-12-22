import { Command } from "commander";
// A JSON import, not a runtime read: `pnpm promote` inlines it, so the bundle in tools/vendor/
// reports this version without a package.json next to it.
import packageJson from "../package.json" with { type: "json" };
import { cockpitCommand } from "./cockpit/index.ts";
import { correctCommand } from "./correct/index.ts";
import { decideCommand, invocation } from "./decide/index.ts";
import { evidenceCommand } from "./evidence/index.ts";
import { factoryCommand } from "./factory/index.ts";
import { gateCommand } from "./gate/index.ts";
import { hookCommand } from "./hook/index.ts";
import { initCommand, updateCommand } from "./init/index.ts";
import { levelCommand } from "./level/index.ts";
import { localCommand } from "./local/index.ts";
import { mapCommand } from "./map/index.ts";
import { metricsCommand } from "./metrics/index.ts";
import { policyCommand } from "./policy/index.ts";
import { ratchetCommand } from "./ratchet/index.ts";
import { receiptCommand } from "./receipt/index.ts";
import { reviewCommand } from "./review/index.ts";
import { rulesCommand } from "./rules/index.ts";
import { skillsCommand } from "./skills/index.ts";
import { taskCommand } from "./task/index.ts";
import { usageCommand } from "./usage/index.ts";
import { verifyCommand } from "./verify-skill/index.ts";
import { driveCommand } from "./verify/index.ts";

/**
 * Builds the `aletha` command tree. Options are positional, so `evidence run` gets `--` as is.
 * `evidence audit` gets the bound `invocation` here, created per audit for the prepared issue
 * (#1139), so no module the gate imports reaches decision code.
 */
export function createProgram(): Command {
  const { version } = packageJson;
  return new Command("aletha")
    .description("Trust layer between coding harness and merge button")
    .version(version)
    .enablePositionalOptions()
    .addCommand(cockpitCommand())
    .addCommand(correctCommand())
    .addCommand(decideCommand())
    .addCommand(driveCommand())
    .addCommand(evidenceCommand(invocation))
    .addCommand(factoryCommand())
    .addCommand(gateCommand())
    .addCommand(hookCommand())
    .addCommand(initCommand())
    .addCommand(levelCommand())
    .addCommand(localCommand())
    .addCommand(mapCommand())
    .addCommand(metricsCommand())
    .addCommand(policyCommand())
    .addCommand(ratchetCommand())
    .addCommand(receiptCommand())
    .addCommand(reviewCommand())
    .addCommand(rulesCommand())
    .addCommand(skillsCommand())
    .addCommand(taskCommand())
    .addCommand(updateCommand())
    .addCommand(usageCommand())
    .addCommand(verifyCommand());
}
