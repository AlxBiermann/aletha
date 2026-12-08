import { Command } from "commander";
import { initDetect } from "./detect.ts";
import type { InitOptions } from "./setup/inputs.ts";
import { runInit } from "./setup/run.ts";
import { runUpdate } from "./update/run.ts";
import type { UpdateOptions } from "./update/run.ts";

function print(code: number, out: readonly string[], err: readonly string[]): void {
  for (const line of out) console.log(line);
  for (const line of err) console.error(line);
  process.exitCode = code;
}

/**
 * `aletha init` (J1): sets a repository up for Aletha: the generator skill, the harnesses' stop
 * hooks, the first policy and gate with the guardrails in baseline mode, the gate workflow and a
 * short `AGENTS.md`. Every path is planned before the first is written, and nothing that exists is
 * overwritten. The subcommand `detect [--root <dir>]` names what the setup starts from and writes
 * nothing.
 */
export function initCommand(): Command {
  const init = new Command("init")
    .description(
      "set a repository up for Aletha: skills, stop hooks, policy, gate, guardrails, AGENTS.md; plans every file first and overwrites nothing",
    )
    .option("--root <dir>", "the repository's root folder (default: the working directory)")
    .option(
      "--harness <names>",
      "the harnesses to wire, separated by commas: claude, omp, cursor, codex (default: the detected ones)",
    )
    .option(
      "--repo <owner/repo>",
      "the repository on GitHub (default: the one the git remote origin names)",
    )
    .option(
      "--cli <command line>",
      "how the repository runs the aletha CLI, written into every file that calls it (default: the package manager's, such as `pnpm exec aletha`; on a root without package.json `npx --yes aletha@<this version>`, required when this aletha is no npm release)",
    )
    .action((options: InitOptions) => {
      const { code, out, err } = runInit(options);
      print(code, out, err);
    });
  init
    .command("detect")
    .description(
      "name the repository's stack, package manager, TypeScript, harnesses and CI, each with the fact it rests on; writes nothing",
    )
    .option("--root <dir>", "the repository's root folder (default: the working directory)")
    // `init` has a `--root` of its own, which commander fills also when the flag follows `detect`.
    .action((_options: unknown, command: Command) => {
      const { root } = command.optsWithGlobals<{ readonly root?: string }>();
      const { code, lines } = initDetect(root ?? ".");
      print(code, code === 0 ? lines : [], code === 0 ? [] : lines);
    });
  return init;
}

/**
 * `aletha update` (#581, #745): brings the files `aletha init` wrote from a template up to what
 * this Aletha renders for the repository. It replaces what nobody changed, creates what is new,
 * shows the difference for what was changed locally, and rewrites `.aletha/installed.json` last.
 * With `--check` it writes nothing and exits 1 when a file is behind.
 */
export function updateCommand(): Command {
  return new Command("update")
    .description(
      "bring the files aletha init wrote from a template up to what this aletha renders: replace what nobody changed, create what is new, show the difference for what was changed locally",
    )
    .option("--check", "write nothing; name each file's state and exit 1 when one is behind")
    .option("--root <dir>", "the repository's root folder (default: the working directory)")
    .option(
      "--harness <names>",
      "the harnesses whose hook files to update, separated by commas (default: those .aletha/installed.json records, else the detected ones)",
    )
    .option(
      "--repo <owner/repo>",
      "the repository on GitHub (default: the recorded one, else the one the git remote origin names)",
    )
    .option(
      "--cli <command line>",
      "how the repository runs the aletha CLI (default: the recorded one, else the package manager's, or `npx --yes aletha@<this version>` on a root without package.json)",
    )
    .action((options: UpdateOptions) => {
      const { code, out, err } = runUpdate(options);
      print(code, out, err);
    });
}
