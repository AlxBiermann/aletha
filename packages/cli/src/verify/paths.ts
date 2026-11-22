import { existsSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** The output directory of a session below the base directory. */
const DRIVE_CACHE = ".trellis/.cache/drive";

/** The git top level of `cwd` (the nearest ancestor holding `.git`), else `cwd` itself. */
export function baseDir(cwd: string): string {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return cwd;
  }
}

/** The output directory: `--out` resolved against `cwd`, else `<base>/.trellis/.cache/drive/<session>`. */
export function outDir(cwd: string, session: string, out: string | undefined): string {
  return out === undefined ? join(baseDir(cwd), DRIVE_CACHE, session) : resolve(cwd, out);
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
