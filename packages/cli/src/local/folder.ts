// The local folder of a repository and the state root of a work tree (docs/architecture/local-mode.md).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

/** The policy file whose presence makes a folder hold a repository's Aletha files. */
export const POLICY_FILE = ".aletha/policy.json";

/** A refusal: the work tree or the environment cannot name a local folder. One line. */
export class LocalError extends Error {}

export interface LocalOptions {
  /** The environment: `ALETHA_HOME`, and what git runs with. Default: this process's. */
  readonly env?: NodeJS.ProcessEnv;
  /** The home folder holding `.aletha/` when `ALETHA_HOME` is unset. Default: the user's. */
  readonly home?: string;
}

/** A git work tree: its top folder and the real path of its repository's common dir. */
interface WorkTree {
  readonly top: string;
  readonly commonDir: string;
}

/**
 * The work tree around `dir`; refused when `dir` is not in one. Git runs without the caller's
 * `GIT_*` variables: a hook's `GIT_DIR` would point it at another repository.
 */
function workTree(dir: string, env: NodeJS.ProcessEnv): WorkTree {
  const result = spawnSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
    {
      cwd: dir,
      env: Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_"))),
      encoding: "utf8",
    },
  );
  const [top, commonDir] = result.status === 0 ? result.stdout.split("\n") : [];
  if (top === undefined || top === "" || commonDir === undefined || commonDir === "") {
    throw new LocalError(`not in a git work tree: ${dir}`);
  }
  return { top, commonDir: realpathSync(commonDir) };
}

/** The top folder of the git work tree around `dir`; refused when `dir` is not in one. */
export function workTreeTop(dir: string, options: LocalOptions = {}): string {
  return workTree(dir, options.env ?? process.env).top;
}

/** `<name>-<8 hex>` of the repository whose common dir has the real path `commonDir`. */
function folderKey(commonDir: string): string {
  const own = basename(commonDir);
  const name = own === ".git" ? basename(dirname(commonDir)) : own.replace(/\.git$/, "");
  const hash = createHash("sha256").update(commonDir).digest("hex").slice(0, 8);
  return `${name.replace(/[^A-Za-z0-9._-]/g, "-")}-${hash}`;
}

/** `ALETHA_HOME`, else `<home>/.aletha`; refused when `ALETHA_HOME` is set and not absolute. */
function alethaHome(options: LocalOptions, env: NodeJS.ProcessEnv): string {
  const home = env.ALETHA_HOME;
  if (home === undefined) return join(options.home ?? homedir(), ".aletha");
  if (!isAbsolute(home)) {
    throw new LocalError(`ALETHA_HOME must be an absolute path, got "${home}"`);
  }
  return home;
}

/**
 * The absolute path of the local folder of the repository around `tree`: `<home>/<key>`. Every
 * work tree of a repository gets the same folder. Reads git, writes nothing.
 */
export function localFolder(tree: string, options: LocalOptions = {}): string {
  const env = options.env ?? process.env;
  const home = alethaHome(options, env);
  return join(home, folderKey(workTree(tree, env).commonDir));
}

/**
 * Where the Aletha files of the work tree whose top folder is `tree` are: `tree` when it holds
 * the policy file (repo files win, without asking git), else the local folder when that holds
 * one, else `tree`. Only the file's presence counts.
 */
export function stateRoot(tree: string, options: LocalOptions = {}): string {
  if (existsSync(join(tree, POLICY_FILE))) return tree;
  const folder = localFolder(tree, options);
  return existsSync(join(folder, POLICY_FILE)) ? folder : tree;
}
