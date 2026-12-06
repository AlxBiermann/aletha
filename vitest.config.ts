import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { defineConfig } from "vitest/config";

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

export default defineConfig({
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "tools/**/*.test.mjs",
      ".agents/skills/verify-aletha/scripts/*.test.mjs",
    ],
    testTimeout: SPAWNING_TESTS_MS,
    hookTimeout: SPAWNING_TESTS_MS,
    env: { NODE_COMPILE_CACHE: COMPILE_CACHE_DIR, PATH: testPath() },
  },
});
