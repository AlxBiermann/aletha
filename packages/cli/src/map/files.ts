import { existsSync, readdirSync } from "node:fs";
import { join, posix, resolve } from "node:path";

const SKILLS_DIR = ".agents/skills";
export const DEFAULT_LOCATION = `${SKILLS_DIR}/verify-*/features`;

/**
 * Every `*.md` file in `dir` except `README.md`, sorted; `dir` is resolved against `root` (an
 * absolute `dir` stays as it is).
 */
export function featureFiles(dir: string, root = "."): string[] {
  return readdirSync(resolve(root, dir), { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md") && e.name !== "README.md")
    .map((e) => posix.join(dir, e.name))
    .sort();
}

/** Feature-map files of every `verify-*` skill under `root`, as `root`-relative POSIX paths. */
export function defaultFeatureFiles(root = "."): string[] {
  if (!existsSync(join(root, SKILLS_DIR))) return [];
  return readdirSync(join(root, SKILLS_DIR))
    .filter((name) => name.startsWith("verify-"))
    .sort()
    .map((name) => posix.join(SKILLS_DIR, name, "features"))
    .filter((dir) => existsSync(join(root, dir)))
    .flatMap((dir) => featureFiles(dir, root));
}
