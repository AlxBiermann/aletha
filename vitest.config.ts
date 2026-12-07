import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

// Many tests and hooks spawn `git` and `node`. With four test suites on one machine (load average
// 10 to 75) the slowest test measured 17 s under the gate's worker cap and 36 s without it
// (#200); vitest's defaults (5 s per test, 10 s per hook) fail them without a defect. A real hang
// is still ended by the stop hook's and CI's time limits.
const SPAWNING_TESTS_MS = 60_000;

// Node's compile cache for vitest's workers and every process a test starts with its environment
// (#303): the CLI started from TypeScript sources, hundreds of times per run, starts about 40 %
// faster from a warm entry; plain `.mjs` tools gain nothing measurable. Node keys an entry by the
// module's absolute URL and checks it against hashes of the source and of the entry before using
// it; it writes through a temporary file and a rename. So worktrees share the directory without
// touching each other's entries, a stale or damaged entry is recompiled, and no result depends on
// it. Under the OS temp dir, never in the repository (docs/architecture/gate-exec-time.md).
const COMPILE_CACHE_DIR = join(tmpdir(), "aletha-node-compile-cache");

// The cache only grows (#671): every copy of a fixture in a new temp path writes new entries, and
// Node removes none (1.1 GB in 108 288 files, 55 619 of them from one day). So a run starts a new
// directory once the present one is older than this; the next starts of each module compile once.
const COMPILE_CACHE_DAYS = 3;
const DAY_MS = 86_400_000;
/** The file in a cache directory whose modification time is the directory's birth. */
const BORN = "created";

/**
 * Removes `dirs` in a process of its own, so that a run never waits for 100 000 files. A removal
 * that cannot start (no process left) is left to the next replacement.
 */
function removeDetached(dirs: readonly string[]): void {
  const script =
    'for (const dir of process.argv.slice(1)) { try { require("node:fs").rmSync(dir, { recursive: true, force: true }); } catch {} }';
  const child = spawn(process.execPath, ["-e", script, ...dirs], {
    detached: true,
    stdio: "ignore",
  });
  // Without a listener a failed spawn would end the test run as an unhandled `error` event.
  child.on("error", () => undefined);
  child.unref();
}

/** When the cache directory `dir` was born, in ms; null when it is none of ours yet. */
function born(dir: string): number | null {
  try {
    return statSync(join(dir, BORN)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Puts a new cache directory, born at once, in the place of `dir`: the new one is made beside it
 * with its birth file and renamed into place, never made in place and filled afterwards; the old
 * one is moved aside first. Another run doing the same at the same time moves away or keeps out
 * the other's new directory, and a process of another run that starts between the two renames
 * lets Node make `dir` anew without a birth file, which keeps this run's new one out: either way
 * there is one directory at `dir`, and one without a birth file is replaced by the next run.
 * Whatever happened, every directory moved aside, by this run or an earlier one, is handed to
 * `remove`.
 */
function replaceCacheDir(dir: string, now: number, remove: typeof removeDetached): void {
  const tag = `${String(process.pid)}-${String(now)}`;
  const fresh = `${dir}.new-${tag}`;
  try {
    mkdirSync(fresh, { recursive: true });
    writeFileSync(join(fresh, BORN), "");
    try {
      renameSync(dir, `${dir}.old-${tag}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    renameSync(fresh, dir);
  } finally {
    // Still there when a step failed, or when another run's new directory was in place first.
    rmSync(fresh, { recursive: true, force: true });
    const olds = readdirSync(dirname(dir)).filter((name) =>
      name.startsWith(`${basename(dir)}.old-`),
    );
    if (olds.length > 0) remove(olds.map((name) => join(dirname(dir), name)));
  }
}

/**
 * The compile cache directory `dir` for a run at `now`: kept while it is at most
 * `COMPILE_CACHE_DAYS` old; an older one, one without a birth file (from before #671) and one
 * born in the future are replaced (`replaceCacheDir`). The cache only saves time, so a
 * replacement that fails (another user's directory under a shared temp dir, another run's new
 * directory in place first) is no error: the run goes on with what is at `dir`.
 */
export function freshCacheDir(dir: string, now = Date.now(), remove = removeDetached): string {
  const birth = born(dir);
  if (birth !== null && birth <= now && now - birth <= COMPILE_CACHE_DAYS * DAY_MS) return dir;
  try {
    replaceCacheDir(dir, now, remove);
  } catch {
    // Nothing to report: Node treats a cache directory it cannot use as no cache.
  }
  return dir;
}

// The tests' git (#670): on macOS `/usr/bin/git` is xcrun's shim, which looks up the developer
// tools on every start, 12.9 ms against 6.0 ms for the binary it runs, and the suite starts git
// more than 15 000 times. A link to that binary first on PATH reaches every test and its children.
const SHIM = "/usr/bin/git";
/** Holds one symlink, `git`, to the binary `xcrun -f git` names; under the OS temp dir like the compile cache. */
const GIT_LINK_DIR = join(tmpdir(), "aletha-test-git");

/** The target of the symlink at `link`; null when there is none. */
function linked(link: string): string | null {
  try {
    return readlinkSync(link);
  } catch {
    return null;
  }
}

/** The tests' PATH: on macOS, when the first `git` on PATH is xcrun's shim, a link to the binary first. */
function testPath(): string {
  const path = process.env.PATH ?? "";
  if (process.platform !== "darwin") return path;
  const dirs = path.split(delimiter).filter((dir) => dir !== "");
  if (dirs.map((dir) => join(dir, "git")).find((file) => existsSync(file)) !== SHIM) return path;
  const found = spawnSync("/usr/bin/xcrun", ["-f", "git"], { encoding: "utf8" });
  const binary = found.status === 0 ? found.stdout.trim() : "";
  if (binary === "" || !existsSync(binary)) return path;
  const link = join(GIT_LINK_DIR, "git");
  if (linked(link) !== binary) {
    mkdirSync(GIT_LINK_DIR, { recursive: true });
    const fresh = `${link}.${String(process.pid)}`;
    rmSync(fresh, { force: true });
    symlinkSync(binary, fresh);
    // A rename replaces the name in one step: a test of another run never finds `git` missing.
    renameSync(fresh, link);
  }
  return `${GIT_LINK_DIR}${delimiter}${path}`;
}

/** Every test file, as globs from the repository's top level. */
const TEST_FILES = [
  "packages/*/src/**/*.test.ts",
  "tools/**/*.test.mjs",
  ".agents/skills/verify-aletha/scripts/*.test.mjs",
];
// The tests of `core` are pure (`gate:boundaries`: they import only `zod` and `vitest`), so they
// share their workers instead of a process per file (#671: 15.9 CPU-s for the 43 files isolated,
// 4.6 shared). Every other test file may change its process (directory, environment, mocks) and
// keeps one of its own.
const PURE_TEST_FILES = "packages/core/src/**/*.test.ts";

export default defineConfig({
  test: {
    testTimeout: SPAWNING_TESTS_MS,
    hookTimeout: SPAWNING_TESTS_MS,
    env: { NODE_COMPILE_CACHE: freshCacheDir(COMPILE_CACHE_DIR), PATH: testPath() },
    projects: [
      { extends: true, test: { name: "pure", include: [PURE_TEST_FILES], isolate: false } },
      {
        extends: true,
        test: {
          name: "spawning",
          include: TEST_FILES,
          exclude: [...configDefaults.exclude, PURE_TEST_FILES],
        },
      },
    ],
  },
});
