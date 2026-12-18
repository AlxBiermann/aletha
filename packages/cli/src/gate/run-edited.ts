import { lstatSync, realpathSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { hasEdit } from "@aletha/core";
import type { GateCheck } from "@aletha/core";
import { GateRefusal } from "./run-config.ts";

// `aletha gate run --edited <path…>`: the rows with an `edit` command, run over the files an agent
// just edited. Which paths count and which flags it refuses; `planCheck` builds the commands.

/** What an edit run needs to know of the other flags. */
export interface EditedFlags {
  readonly edited?: readonly string[] | undefined;
  readonly changed?: boolean | undefined;
  readonly fix?: boolean | undefined;
  readonly phase?: string | undefined;
}

/**
 * Refuses `--edited` without a path, and with `--changed`, `--fix` or `--phase`: each would change
 * which rows run over which files.
 */
export function refuseEdited({ edited, changed, fix, phase }: EditedFlags): void {
  if (edited === undefined) return;
  const clash = (
    [
      ["--changed", changed === true],
      ["--fix", fix === true],
      ["--phase", phase !== undefined],
    ] as const
  ).find(([, given]) => given);
  if (clash !== undefined) {
    throw new GateRefusal(
      `gate: --edited and ${clash[0]} exclude each other; --edited runs the edit command of each row over the edited files`,
    );
  }
  if (edited.length === 0) throw new GateRefusal("gate: --edited needs at least one path");
}

/**
 * The checks of an edit run: the run checks with an `edit` command among `selected`, in file
 * order. Refuses when none has one, naming the selected checks, as a `--phase` that selects
 * nothing is refused: a run over the edited files that checks nothing is no green.
 */
export function editChecks(selected: readonly GateCheck[]): readonly GateCheck[] {
  const checks = selected.filter(hasEdit);
  if (checks.length > 0) return checks;
  const ids = selected.map((check) => check.id).join(", ");
  throw new GateRefusal(`gate: --edited: no selected check has an edit command (${ids})`);
}

/** An unavailable path gives neither an edited file nor an identity to compare for `--results`. */
export function probePath<T>(path: string, lookup: (path: string) => T): T | undefined {
  try {
    return lookup(path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    if ("syscall" in error || error.code === "ERR_ACCESS_DENIED") return undefined;
    if (error.code === "ERR_INVALID_ARG_VALUE" && path.includes("\0")) return undefined;
    throw error;
  }
}

/** Resolve directory links, but keep only a regular file, never a link, at the last segment. */
function editedFile(path: string): string | null {
  const parent = probePath<string>(dirname(path), realpathSync);
  if (parent === undefined) return null;
  const real = join(parent, basename(path));
  return probePath<Stats>(real, lstatSync)?.isFile() === true ? real : null;
}

/**
 * The edited files of `paths` as repo-relative POSIX paths in the judged `tree`, each once, in the
 * order given: a path resolves against `judge` (the caller's working directory) unless absolute,
 * and is kept when it is a regular file inside `tree`. A path outside it, a missing one, a
 * directory and a symlink are dropped.
 */
export function editedFiles(paths: readonly string[], judge: string, tree: string): string[] {
  const realTree = realpathSync(tree);
  const kept = new Set<string>();
  for (const path of paths) {
    const real = editedFile(resolve(judge, path));
    if (real === null) continue;
    const inTree = relative(realTree, real);
    if (inTree === "" || isAbsolute(inTree) || inTree === ".." || inTree.startsWith(`..${sep}`)) {
      continue;
    }
    kept.add(inTree.split(sep).join("/"));
  }
  return [...kept];
}
