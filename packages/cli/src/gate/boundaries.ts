import { ElectronBoundariesError, electronBoundariesConfig } from "@aletha/core";
import type { ElectronLayout } from "@aletha/core";
import type { Command } from "commander";

/**
 * `aletha gate boundaries --main <regex> --preload <regex> --renderer <regex> [--shared <regex>]
 * [--ts-config <file>]`:
 * prints the dependency-cruiser config `aletha init` writes for an Electron repository, for the
 * layout given; writes no file.
 */
export function addBoundariesCommand(gate: Command): void {
  gate
    .command("boundaries")
    .description(
      "print a dependency-cruiser config with the rules for Electron's process boundaries, for the paths each process's code is at",
    )
    .requiredOption("--main <regex>", "paths of the main process's code, such as '^src/main/'")
    .requiredOption("--preload <regex>", "paths of the preload script, such as '^src/preload/'")
    .requiredOption("--renderer <regex>", "paths of the page's code, such as '^src/renderer/'")
    .option("--shared <regex>", "paths of the code every process imports; adds its two rules")
    .option("--ts-config <file>", 'the tsconfig whose "paths" the imports use as aliases')
    .action(({ tsConfig, ...layout }: ElectronLayout & { readonly tsConfig?: string }) => {
      try {
        process.stdout.write(electronBoundariesConfig(layout, tsConfig));
      } catch (error) {
        if (!(error instanceof ElectronBoundariesError)) throw error;
        for (const issue of error.issues) console.error(`gate boundaries: --${issue}`);
        process.exitCode = 1;
      }
    });
}
