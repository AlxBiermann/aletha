import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { GATE_CONFIG_PATH } from "@aletha/core";
import { LocalError, stateRoot, workTreeTop } from "../local/index.ts";
import { GateRefusal } from "./run-config.ts";
import { refuseEdited } from "./run-edited.ts";
import type { EditedFlags } from "./run-edited.ts";
import { openResults } from "./run-result.ts";
import type { ResultsSink } from "./run-result.ts";

/** The options of a run that decide who judges what (a part of `GateRunOptions`). */
export interface SideFlags extends EditedFlags {
  readonly cwd?: string | undefined;
  readonly root?: string | undefined;
  readonly results?: string | undefined;
}

/** Who judges what in a run, and where its results go. */
export interface RunSides {
  /** The caller's working directory: `--edited` paths and `--results` resolve against it. */
  readonly caller: string;
  /** The judge: the caller, or in local mode the local folder. */
  readonly judge: string;
  /** The judged tree: every check's working directory. */
  readonly tree: string;
  /** The gate config, as given, `.aletha/gate.json`, or the local folder's (absolute). */
  readonly configFile: string;
  /** The local folder in local mode, where the built-ins read the Aletha files; else undefined. */
  readonly stateRoot: string | undefined;
  readonly sink: ResultsSink | undefined;
}

/** Why `statSync` finds no directory at a path: missing, below a file, unreadable, a link loop. */
const NO_DIRECTORY = new Set(["ENOENT", "ENOTDIR", "EACCES", "ELOOP", "ENAMETOOLONG"]);

/** True when `path` is a directory; false when it is missing, something else, or unreadable. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    if (error instanceof Error && "code" in error && NO_DIRECTORY.has(String(error.code))) {
      return false;
    }
    throw error;
  }
}

/**
 * The absolute path of the judged tree: `root` resolved against `judge`, else `judge`. Refuses an
 * empty `root` and one that is no directory, quoting it as given.
 */
function judgedTree(root: string | undefined, judge: string): string {
  if (root === undefined) return judge;
  if (root === "") throw new GateRefusal("gate: --root needs a directory");
  const tree = resolve(judge, root);
  if (!isDirectory(tree)) throw new GateRefusal(`gate: --root ${root} is not a directory`);
  return tree;
}

/** Refuses `--fix` together with `--root`: a judge never writes the tree it judges. */
function refuseFixWithRoot({ fix, root }: SideFlags): void {
  if (fix !== true || root === undefined) return;
  throw new GateRefusal("gate: --fix writes the tree it judges; run it without --root");
}

/** The local folder that judges a local-mode run, with the work tree's top level it judges. */
interface LocalJudge {
  readonly folder: string;
  readonly top: string;
}

/**
 * The local judge of a run started in `caller` (docs/architecture/local-mode.md): the local folder
 * and the work tree's top level when `caller` is in a git work tree whose state root is its local
 * folder; undefined outside git and when the state root is the work tree (tracked or no setup). A
 * relative `ALETHA_HOME` is a refusal, one line.
 */
function localJudge(
  caller: string,
  env: NodeJS.ProcessEnv,
): LocalJudge | { refusal: string } | undefined {
  let top: string;
  try {
    top = workTreeTop(caller, { env });
  } catch (error) {
    if (error instanceof LocalError) return undefined;
    throw error;
  }
  try {
    const folder = stateRoot(top, { env });
    return folder === top ? undefined : { folder, top };
  } catch (error) {
    if (!(error instanceof LocalError)) throw error;
    return { refusal: `gate: ${error.message}` };
  }
}

/** The local judge of a run that names neither a config nor a root (`localJudge`); else none. */
function localOf(
  configPath: string | undefined,
  root: string | undefined,
  caller: string,
  env: NodeJS.ProcessEnv,
): LocalJudge | { refusal: string } | undefined {
  if (configPath !== undefined || root !== undefined) return undefined;
  return localJudge(caller, env);
}

/** The default gate config: the local folder's in local mode, else `.aletha/gate.json`. */
function defaultConfig(local: LocalJudge | undefined): string {
  return local === undefined ? GATE_CONFIG_PATH : join(local.folder, GATE_CONFIG_PATH);
}

/** What `openRunResults` found: the caller, the local judge or its refusal, the config, the sink. */
interface OpenedRun {
  readonly caller: string;
  readonly found: LocalJudge | { refusal: string } | undefined;
  readonly local: LocalJudge | undefined;
  readonly configFile: string;
  readonly sink: ResultsSink | undefined;
}

/**
 * Finds the gate config a run reads (the local folder's in local mode) and opens the results file
 * against it: an earlier results file is removed, and one that is the config is refused, never
 * removed. The CLI calls it before it parses the other flags, so a run refused for a bad flag
 * leaves no results file either; a relative `ALETHA_HOME` is not refused here.
 */
export function openRunResults(
  configPath: string | undefined,
  flags: Pick<SideFlags, "cwd" | "root" | "results">,
  env: NodeJS.ProcessEnv,
): OpenedRun {
  const caller = resolve(flags.cwd ?? process.cwd());
  const found = localOf(configPath, flags.root, caller, env);
  const local = found !== undefined && "folder" in found ? found : undefined;
  const configFile = configPath ?? defaultConfig(local);
  const sink = openResults(flags.results, caller, configFile);
  return { caller, found, local, configFile, sink };
}

/**
 * Who judges what. With `configPath` or `root`, or no local folder in use, the caller judges
 * (`root` its judged tree, default itself) as before local mode. Without both, in a work tree whose
 * state root is its local folder, the local folder judges with its `.aletha/gate.json` and the work
 * tree's top level is judged. Opens the results file first (`openRunResults`), so a refused run
 * leaves none; then refuses a relative `ALETHA_HOME`, `fix` with `root`, a bad `edited` and a bad
 * `root`, in that order.
 */
export function runSides(
  configPath: string | undefined,
  flags: SideFlags,
  env: NodeJS.ProcessEnv,
): RunSides {
  const { caller, found, local, configFile, sink } = openRunResults(configPath, flags, env);
  if (found !== undefined && "refusal" in found) throw new GateRefusal(found.refusal);
  refuseFixWithRoot(flags);
  refuseEdited(flags);
  if (local === undefined) {
    const tree = judgedTree(flags.root, caller);
    return { caller, judge: caller, tree, configFile, stateRoot: undefined, sink };
  }
  return {
    caller,
    judge: local.folder,
    tree: local.top,
    configFile,
    stateRoot: local.folder,
    sink,
  };
}
