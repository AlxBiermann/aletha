// The `test` row's vitest arguments (#200; `test.mjs` since #393). Until #670 the row capped vitest
// at half the cores, because several gates ran their suites side by side. Since #670 its
// machine-wide lock (test-lock.mjs) lets one suite run at a time, so outside CI the one that runs
// takes 70 % of the cores (at least 2) instead: vitest's own number, one less than the cores, was
// no faster on 4 performance and 6 efficiency cores and failed timing tests under its load.
// `ALETHA_TEST_WORKERS` overrides that, in and outside CI. Pure; the caller passes the environment
// and the core count (`os.availableParallelism()`).

/** The one override: a positive whole number of vitest workers, used in and outside CI. */
export const WORKERS_ENV = "ALETHA_TEST_WORKERS";

const VITEST_CONFIG = ["--config", "vitest.config.ts"];

/**
 * The worker count for `cores` cores outside CI: 70 % of them, rounded up, at least 2. Most tests
 * start `git` and `node`, each with threads of its own, so a worker per core leaves the cores
 * oversubscribed (measurements: docs/architecture/parallel-work.md, "Gates side by side").
 */
export function defaultWorkers(cores) {
  return Math.max(2, Math.ceil(cores * 0.7));
}

/**
 * The `--maxWorkers` arguments: `{ args }`, empty in CI (`GITHUB_ACTIONS=true`, as
 * `tools/lib/git.mjs` detects it; `CI=true` is set in agent shells too), or `{ error }` for an
 * override that is not a positive whole number.
 */
export function workerArgs(env, cores) {
  const value = env[WORKERS_ENV];
  if (value !== undefined) {
    if (!/^[1-9][0-9]*$/.test(value)) {
      return {
        error: `${WORKERS_ENV}=${JSON.stringify(value)} is not a positive whole number of vitest workers; set it to one (for example ${WORKERS_ENV}=2) or unset it for the default (${String(defaultWorkers(cores))} on this machine, vitest's own in CI)`,
      };
    }
    return { args: [`--maxWorkers=${value}`] };
  }
  if (env.GITHUB_ACTIONS === "true") return { args: [] };
  return { args: [`--maxWorkers=${String(defaultWorkers(cores))}`] };
}

/**
 * The `test` check's whole vitest argument list: `{ args }` or `{ error }` (`workerArgs`). The gate
 * shows the first 40 lines of a red row, so only failing tests print their console output (#1181):
 * a passing test's long report hid the failed assertion.
 */
export function vitestArgs(env, cores) {
  const workers = workerArgs(env, cores);
  if (workers.error) return workers;
  return {
    args: ["run", ...VITEST_CONFIG, ...workers.args, "--reporter=dot", "--silent=passed-only"],
  };
}
