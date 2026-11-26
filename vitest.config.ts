import { tmpdir } from "node:os";
import { join } from "node:path";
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
// it. Under the OS temp dir, never in the repository (docs/architecture.md, "`gate-exec` time").
const COMPILE_CACHE_DIR = join(tmpdir(), "aletha-node-compile-cache");

export default defineConfig({
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "tools/**/*.test.mjs",
      ".agents/skills/verify-aletha/scripts/*.test.mjs",
    ],
    testTimeout: SPAWNING_TESTS_MS,
    hookTimeout: SPAWNING_TESTS_MS,
    env: { NODE_COMPILE_CACHE: COMPILE_CACHE_DIR },
  },
});
