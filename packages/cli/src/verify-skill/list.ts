import { Command } from "commander";
import { target } from "./run-command.ts";
import { targetOptions } from "./target.ts";
import type { TargetOptions } from "./target.ts";

/**
 * `trellis verify list`: one line `<id>\t<status>` per feature map, sorted by id; a map marked
 * `verified` without a matching run record shows as `unrecorded`.
 */
export function listCommand(): Command {
  const command = new Command("list").description(
    "print each feature of a verify skill with the status of its map, one `<id>\\t<status>` line each",
  );
  return targetOptions(command).action((options: TargetOptions) => {
    const found = target("list", options);
    if (found === null) {
      process.exitCode = 1;
      return;
    }
    const features = [...found.lint.features].sort((a, b) => (a.id < b.id ? -1 : 1));
    const unrecorded = new Set(found.records.unrecorded);
    for (const { id, status } of features) {
      console.log(`${id}\t${unrecorded.has(id) ? "unrecorded" : String(status)}`);
    }
  });
}
