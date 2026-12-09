import { Command } from "commander";
import { initDetect } from "./detect.ts";
import { runInitLocal } from "./local/run.ts";
import type { LocalInitOptions } from "./local/run.ts";
import { pinnedCliHelp } from "./setup/inputs.ts";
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
 * overwritten. With `--local` it sets the repository up in its local folder instead, changes
 * nothing in the repository, and wires the harnesses' user-level hooks and the pointer skill
 * `aletha-local` (`local/run.ts`). The subcommand `detect [--root <dir>]` names what the setup
 * starts from and writes nothing.
 */
export function initCommand(): Command {
  const init = new Command("init")
    .description(
      "set a repository up for Aletha: skills, stop hooks, policy, gate, guardrails, AGENTS.md; plans every file first and overwrites nothing",
    )
    .option("--root <dir>", "the repository's root folder (default: the working directory)")
    .option(
      "--harness <names>",
      "the harnesses to wire, separated by commas: claude, omp, cursor, codex (default: the detected ones; with --local the user-level hooks and skills of the harnesses whose user-level folder exists)",
    )
    .option(
      "--repo <owner/repo>",
      "the repository on GitHub (default: the one the git remote origin names)",
    )
    .option(
      "--cli <command line>",
      `how the repository runs the aletha CLI, written into every file that calls it (default: with --local \`aletha\`; else the package manager's, such as \`pnpm exec aletha\`; on a root without package.json ${pinnedCliHelp()})`,
    )
    .option(
      "--local",
      "local mode: set the repository up in its local folder (ALETHA_HOME or ~/.aletha) and change nothing in the repository; --root must be the top folder of a git work tree",
    )
    .option(
      "--base <ref>",
      "with --local: the full ref a task branch starts from and is measured against (default: the ref refs/remotes/origin/HEAD points to, else refs/heads/<current branch>)",
    )
    .action((options: InitOptions & LocalInitOptions & { readonly local?: boolean }) => {
      const { local, ...rest } = options;
      if (local !== true && rest.base !== undefined) {
        print(1, [], ["init: --base: only with --local, which writes a policy with a base"]);
        return;
      }
      const { code, out, err } = local === true ? runInitLocal(rest) : runInit(rest);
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
      `how the repository runs the aletha CLI (default: the recorded one, else the package manager's; on a root without package.json ${pinnedCliHelp()})`,
    )
    .action((options: UpdateOptions) => {
      const { code, out, err } = runUpdate(options);
      print(code, out, err);
    });
}
