import { Command, InvalidArgumentError } from "commander";
import { recordSessions } from "./record.ts";

/** `--since` as a date-time; refused when `Date` cannot read it. */
function sinceArg(value: string): Date {
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) return date;
  throw new InvalidArgumentError("an ISO 8601 date-time, e.g. 2026-12-05T09:00:00Z");
}

/**
 * `aletha usage record [--since <date-time>]`: on a ticket branch, appends the token usage of the
 * work tree's Claude Code and omp sessions to the ticket's usage file without waiting for a stop.
 */
export function usageCommand(): Command {
  const usage = new Command("usage").description("token usage of a ticket's agent sessions");
  usage
    .command("record")
    .description(
      "on a ticket branch, append the token usage of each Claude Code and omp session of this work tree written since the branch was created to the ticket's usage file",
    )
    .option(
      "--since <date-time>",
      "leave out sessions written before (default: branch creation)",
      sinceArg,
    )
    .action(({ since }: { since?: Date }) => {
      const output = recordSessions({
        cwd: process.cwd(),
        ...(since === undefined ? {} : { since }),
      });
      process.stdout.write(output.stdout);
      process.stderr.write(output.stderr);
      process.exitCode = output.exitCode;
    });
  return usage;
}
