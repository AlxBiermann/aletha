import { join } from "node:path";
import { localSkillsRoot } from "../skills/index.ts";

/**
 * The folder whose `.agents/skills` `verify install` and `verify new` write into, and how their
 * messages show a path below it; or the refusal (one line).
 */
export type WriteRoot =
  { ok: true; root: string; shown: (path: string) => string } | { ok: false; refusal: string };

/**
 * `--root` when given; else the local folder when that is the state root of the work tree around
 * the working directory, its paths shown absolute, since it is no folder the user works in; else
 * the working directory. A relative `ALETHA_HOME` there is refused.
 */
export function writeRoot(root: string | undefined): WriteRoot {
  const asTyped = (path: string): string => path;
  if (root !== undefined) return { ok: true, root, shown: asTyped };
  const local = localSkillsRoot(".");
  if (!local.ok) return local;
  const { folder } = local;
  if (folder === null) return { ok: true, root: ".", shown: asTyped };
  return { ok: true, root: folder, shown: (path) => join(folder, path) };
}
