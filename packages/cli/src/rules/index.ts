import { Command } from "commander";
import { AST_GREP_VERSION, RULES_DIR, runRules, type RulesOptions } from "./run.ts";

export { ownRuleFixes } from "./fixes.ts";

/**
 * `aletha rules --out <file> [--root <dir>] [--ast-grep <path>]`: Aletha's own rules for languages
 * other than JavaScript, run with ast-grep; the log is what `aletha ratchet --sarif` judges.
 * `rulesDir` is where the rules are read from.
 */
export function rulesCommand(rulesDir: string = RULES_DIR): Command {
  return new Command("rules")
    .description(
      "run Aletha's rules for languages other than JavaScript with ast-grep and write its SARIF log for aletha ratchet --sarif",
    )
    .requiredOption("--out <file>", "where the SARIF log is written; its folder is created")
    .option(
      "--root <dir>",
      "the folder scanned, and the folder the log's paths are relative to (default: the working directory)",
    )
    .option(
      "--ast-grep <path>",
      `the ast-grep executable to run (default: @ast-grep/cli@${AST_GREP_VERSION} through the npx next to the running Node)`,
    )
    .action((options: RulesOptions) => {
      process.exitCode = runRules(options, rulesDir);
    });
}
