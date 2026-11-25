import { Command } from "commander";
import { initDetect } from "./detect.ts";

/**
 * `aletha init` (J1): sets a repository up for Aletha. So far it has the one subcommand
 * `detect [--root <dir>]`, which names what the setup starts from and writes nothing.
 */
export function initCommand(): Command {
  const init = new Command("init").description("set a repository up for Aletha");
  init
    .command("detect")
    .description(
      "name the repository's stack, package manager, TypeScript, harnesses and CI, each with the fact it rests on; writes nothing",
    )
    .option("--root <dir>", "the repository's root folder (default: the working directory)")
    .action((options: { readonly root?: string }) => {
      const { code, lines } = initDetect(options.root ?? ".");
      for (const line of lines) {
        if (code === 0) console.log(line);
        else console.error(line);
      }
      process.exitCode = code;
    });
  return init;
}
