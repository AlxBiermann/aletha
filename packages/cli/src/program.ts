import { readFileSync } from "node:fs";
import { Command } from "commander";
import { evidenceCommand } from "./evidence/index.ts";
import { gateCommand } from "./gate/index.ts";
import { mapCommand } from "./map/index.ts";
import { policyCommand } from "./policy/index.ts";

/** Builds the `trellis` command tree. Options are positional, so `evidence run` gets `--` as is. */
export function createProgram(): Command {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  return new Command("trellis")
    .description("Trust layer between coding harness and merge button")
    .version(version)
    .enablePositionalOptions()
    .addCommand(evidenceCommand())
    .addCommand(gateCommand())
    .addCommand(mapCommand())
    .addCommand(policyCommand());
}
