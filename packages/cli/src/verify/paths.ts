import { existsSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** The output directory of a session below the base directory. */
export const DRIVE_CACHE = ".trellis/.cache/drive";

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

/** `screenshot-<k>`, with `k` one above the highest `screenshot-<n>.png` in `out` (1 when none). */
export function nextScreenshotName(out: string): string {
  const taken = existsSync(out)
    ? readdirSync(out).map((file) => /^screenshot-(\d+)\.png$/.exec(file)?.[1])
    : [];
  const highest = Math.max(0, ...taken.filter((n) => n !== undefined).map(Number));
  return `screenshot-${String(highest + 1)}`;
}
