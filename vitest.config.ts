import { defineConfig } from "vitest/config";

// Many tests and hooks spawn `git` and `node`. With four test suites on one machine (load average
// 10 to 75) the slowest test measured 17 s under the gate's worker cap and 36 s without it
// (#200); vitest's defaults (5 s per test, 10 s per hook) fail them without a defect. A real hang
// is still ended by the stop hook's and CI's time limits.
const SPAWNING_TESTS_MS = 60_000;

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "tools/**/*.test.mjs"],
    testTimeout: SPAWNING_TESTS_MS,
    hookTimeout: SPAWNING_TESTS_MS,
  },
});
