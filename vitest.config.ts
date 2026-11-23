import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// Many tests and hooks spawn `git` and `node`. With four test suites on one machine (load average
// 10 to 75) the slowest test measured 17 s under the gate's worker cap and 36 s without it
// (#200); vitest's defaults (5 s per test, 10 s per hook) fail them without a defect. A real hang
// is still ended by the stop hook's and CI's time limits.
const SPAWNING_TESTS_MS = 60_000;

// Node's compile cache for every process a test starts that inherits its environment (#303): the
// CLI from TypeScript sources and the tools start hundreds of times per run, and a warm entry saves
// about half of each start. Node keys an entry by the module's absolute path and checks the
// source's hash before using it; it writes through a temporary file and a rename. So worktrees
// share the directory without touching each other's entries, a stale or damaged entry is
// recompiled, and no result depends on it. Under the OS temp dir, never in the repository.
const COMPILE_CACHE_DIR = join(tmpdir(), "trellis-node-compile-cache");

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "tools/**/*.test.mjs"],
    testTimeout: SPAWNING_TESTS_MS,
    hookTimeout: SPAWNING_TESTS_MS,
    env: { NODE_COMPILE_CACHE: COMPILE_CACHE_DIR },
  },
});
