import { LocalError, stateRoot, workTreeTop } from "../local/index.ts";

// `--local` of `aletha hook stop` and `aletha hook edit` (docs/architecture/local-mode.md): wired
// in a harness's user-level files, the hook runs in every session on the machine and gates only a
// repository whose state root is its local folder.

/**
 * Where a `--local` hook works. `silent`: outside a git work tree, in a work tree that holds
 * `.aletha/policy.json` (its own hook gates it), or in a repository without a local folder with a
 * policy. `unknown`: whether there is a local folder cannot be told (`cause`, one line: a relative
 * `ALETHA_HOME`, a failure of the file system). `local`: the work tree's top level and its local
 * folder.
 */
export type LocalSides =
  | { readonly kind: "silent" }
  | { readonly kind: "unknown"; readonly cause: string }
  | { readonly kind: "local"; readonly tree: string; readonly folder: string };

/** The sides of a `--local` hook run in `cwd` (`LocalSides`). Reads git, writes nothing, never throws. */
export function localSides(cwd: string, env: NodeJS.ProcessEnv): LocalSides {
  let tree: string;
  try {
    tree = workTreeTop(cwd, { env });
  } catch (error) {
    if (error instanceof LocalError) return { kind: "silent" };
    return { kind: "unknown", cause: error instanceof Error ? error.message : String(error) };
  }
  try {
    // The work tree's own policy wins, without looking at the local folder.
    const folder = stateRoot(tree, { env });
    return folder === tree ? { kind: "silent" } : { kind: "local", tree, folder };
  } catch (error) {
    return { kind: "unknown", cause: error instanceof Error ? error.message : String(error) };
  }
}
