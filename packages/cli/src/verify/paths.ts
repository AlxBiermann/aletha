import { existsSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { LocalError, stateRoot, workTreeTop } from "../local/index.ts";
import type { LocalOptions } from "../local/index.ts";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { DriveWebError } from "./failure.ts";

/** The output directory of a session below the base directory. */
const DRIVE_CACHE = ".aletha/.cache/drive";

/** The nearest ancestor of `cwd` holding `.git`, if any. */
function gitTop(cwd: string): string | undefined {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * Where the output and the printed paths are rooted. The git top level of `cwd` (the nearest
 * ancestor holding `.git`), else `cwd`; without `--out` (`out` undefined) its state root instead,
 * so the repository's local folder in local mode. The top level stays when it holds the policy or
 * when git does not take it for a work tree's top (an empty `.git`, or one git skips for an outer
 * repository). Refused, as a `DriveWebError`, when `ALETHA_HOME` cannot name a local folder.
 */
export function baseDir(cwd: string, out: string | undefined, options: LocalOptions = {}): string {
  const top = gitTop(cwd);
  if (top === undefined) return cwd;
  if (out !== undefined || existsSync(join(top, DEFAULT_POLICY_PATH))) return top;
  try {
    if (workTreeTop(top, options) !== realpathSync(top)) return top;
  } catch (error) {
    if (error instanceof LocalError) return top;
    throw error;
  }
  try {
    return stateRoot(top, options);
  } catch (error) {
    if (error instanceof LocalError) throw new DriveWebError(error.message);
    throw error;
  }
}

/** The output directory: `--out` resolved against `cwd`, else `<base>/.aletha/.cache/drive/<session>`. */
export function outDir(
  base: string,
  cwd: string,
  session: string,
  out: string | undefined,
): string {
  return out === undefined ? join(base, DRIVE_CACHE, session) : resolve(cwd, out);
}

/** `file` relative to `base` in POSIX form, or absolute when it lies outside `base`. */
export function artifactPath(base: string, file: string): string {
  const path = relative(base, file);
  if (path === "" || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) return file;
  return path.split(sep).join("/");
}

/**
 * `<prefix>-<k>`, with `k` one above the highest `<prefix>-<n><ext>` in `out` (1 when none);
 * `prefix` and `ext` are literal (`screenshot`, `.png`).
 */
export function nextName(out: string, prefix: string, ext: string): string {
  const taken = existsSync(out)
    ? readdirSync(out).map((file) =>
        file.startsWith(`${prefix}-`) && file.endsWith(ext)
          ? /^\d+$/.exec(file.slice(prefix.length + 1, file.length - ext.length))?.[0]
          : undefined,
      )
    : [];
  const highest = Math.max(0, ...taken.filter((n) => n !== undefined).map(Number));
  return `${prefix}-${String(highest + 1)}`;
}
