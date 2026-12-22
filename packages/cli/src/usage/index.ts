import { Command, InvalidArgumentError } from "commander";
import { recordSessions } from "./record.ts";

// The one way a command that dispatched an advisory call hands its usage over (#1126): bind the
// work context before the dispatch, stage each call after it. `usage record` is the only importer.
export { bindAdvisoryUsage } from "./record.ts";
export type { AdvisoryBinding } from "./record.ts";
export type { AdvisoryCall, StageOutcome } from "./advisory.ts";
// What the factory's meter reads while an agent runs: the session files of its work tree.
export { findSessions } from "./sessions.ts";
export type { SessionFile } from "./sessions.ts";
// One session file by its id or path, for `aletha correct session`.
export { namedSession } from "./named-session.ts";
export { findSubagentSessions } from "./subagents.ts";

/** `--since` as a date-time; refused when `Date` cannot read it. */
function sinceArg(value: string): Date {
  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) return date;
  throw new InvalidArgumentError("an ISO 8601 date-time, e.g. 2026-12-05T09:00:00Z");
}

/**
 * `aletha usage record [--since <date-time>] [--allow-none]`: on a ticket branch, appends the token
 * usage of the work tree's Claude Code, omp and Codex sessions, omp subagent sessions included, to the
 * ticket's usage file without waiting for a stop, and imports the advisory calls staged for the
 * ticket branch in this work tree.
 */
export function usageCommand(): Command {
  const usage = new Command("usage").description(
    "token usage of a ticket's agent sessions and advisory calls",
  );
  usage
    .command("record")
    .description(
      "on a ticket branch, append the token usage of each Claude Code, omp and Codex session, omp subagent sessions included, that ran in this work tree since the branch was created to the ticket's usage file, and import the advisory calls staged here for the branch, each once",
    )
    .option(
      "--since <date-time>",
      "leave out sessions that began and advisory calls dispatched before (default: branch creation)",
      sinceArg,
    )
    .option("--allow-none", "exit 0 when no session is found (the warning stays on stderr)")
    .action(({ since, allowNone }: { since?: Date; allowNone?: boolean }) => {
      const output = recordSessions({
        cwd: process.cwd(),
        allowNone: allowNone === true,
        ...(since === undefined ? {} : { since }),
      });
      process.stdout.write(output.stdout);
      process.stderr.write(output.stderr);
      process.exitCode = output.exitCode;
    });
  return usage;
}
