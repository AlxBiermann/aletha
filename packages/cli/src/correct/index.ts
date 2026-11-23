import { Command } from "commander";
import { runCorrect } from "./correct.ts";
import type { AddOptions, CollectOptions } from "./correct.ts";

const FILE_HELP = "queue file (default: .trellis/corrections.jsonl at the git repository root)";

/** `trellis correct add|collect|report [--file <path>]`. */
export function correctCommand(): Command {
  const correct = new Command("correct").description(
    "the correction queue .trellis/corrections.jsonl: record mistakes, collect them, find classes",
  );
  correct
    .command("add")
    .description("append one entry with today's date and rule null")
    .requiredOption(
      "--class <class>",
      "kebab-case class of the mistake, unclassified, or dismissed",
    )
    .requiredOption("--source <source>", "PR, issue, or commit URL")
    .requiredOption("--note <note>", "one sentence")
    .option("--file <path>", FILE_HELP)
    .action((options: AddOptions) => {
      process.exitCode = runCorrect("add", options);
    });
  correct
    .command("collect")
    .description(
      "queue revert commits, added workaround comments, and the blocker and major findings of added review records on main since a date as unclassified; skips known sources",
    )
    .requiredOption("--since <date>", "YYYY-MM-DD; commits with this committer date or later")
    .option("--file <path>", FILE_HELP)
    .action((options: CollectOptions) => {
      process.exitCode = runCorrect("collect", options);
    });
  correct
    .command("report")
    .description(
      "print `<class> <count>` for each class with 2+ entries and no rule, then the unclassified count",
    )
    .option("--file <path>", FILE_HELP)
    .action((options: { file?: string }) => {
      process.exitCode = runCorrect("report", options);
    });
  return correct;
}
