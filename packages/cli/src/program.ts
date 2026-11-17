import { readFileSync } from "node:fs";
import { Command } from "commander";
import { mapCommand } from "./map/index.ts";
import { policyCommand } from "./policy/index.ts";

/** Builds the `trellis` command tree. */
export function createProgram(): Command {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  return new Command("trellis")
    .description("Trust layer between coding harness and merge button")
    .version(version)
    .addCommand(mapCommand())
    .addCommand(policyCommand());
}
