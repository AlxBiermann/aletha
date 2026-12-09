import { existsSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { LocalError, localFolder, stateRoot, workTreeTop } from "./folder.ts";

export { LocalError, localFolder, stateRoot, workTreeTop } from "./folder.ts";
export type { LocalOptions } from "./folder.ts";

/**
 * What `aletha local path` prints for the work tree around `dir`: the local folder (exit 0), or
 * why the repository has none in use (exit 1). Writes nothing.
 */
function localPath(dir: string): { line: string; exitCode: number } {
  try {
    const top = workTreeTop(dir);
    // Named before the state root, so a relative ALETHA_HOME is refused in every repository.
    const folder = localFolder(top);
    if (stateRoot(top) === folder) return { line: folder, exitCode: 0 };
    if (existsSync(join(top, DEFAULT_POLICY_PATH))) {
      return {
        line: `local: this repository keeps its Aletha files in its work tree (${DEFAULT_POLICY_PATH})`,
        exitCode: 1,
      };
    }
    return {
      line: `local: this repository has no local folder (${folder}); create it with aletha init --local`,
      exitCode: 1,
    };
  } catch (error) {
    if (!(error instanceof LocalError)) throw error;
    return { line: `local: ${error.message}`, exitCode: 1 };
  }
}

/** `aletha local path [--root <dir>]`. */
export function localCommand(): Command {
  const local = new Command("local").description(
    "the local folder that holds a repository's Aletha files in local mode",
  );
  local
    .command("path")
    .description("print the local folder of this repository, or why it has none")
    .option("--root <dir>", "a folder in the work tree (default: the working directory)")
    .action(({ root }: { root?: string }) => {
      const { line, exitCode } = localPath(root ?? process.cwd());
      if (exitCode === 0) console.log(line);
      else console.error(line);
      process.exitCode = exitCode;
    });
  return local;
}
