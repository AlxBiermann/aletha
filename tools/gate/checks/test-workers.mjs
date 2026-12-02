// The `test` row's vitest arguments (#200; `test.mjs` since #393). Several worktrees run the gate
// on one machine at once; vitest alone starts cores - 1 workers per run, so four gates start four
// times the cores and tests that spawn `git` or `node` time out. Outside CI the check caps the
// workers at half the cores (at least 2); `ALETHA_TEST_WORKERS` overrides that everywhere. Pure;
// the caller passes the environment and the core count (`os.availableParallelism()`).

/** The one override: a positive whole number of vitest workers, used in and outside CI. */
export const WORKERS_ENV = "ALETHA_TEST_WORKERS";

const VITEST_CONFIG = ["--config", "vitest.config.ts"];

/**
 * The worker cap for `cores` cores outside CI: half of them, at least 2. Two gates fill the cores;
 * from two gates at once the slowest test took a third to a half less time than uncapped, while
 * each suite is faster only from four gates on, and alone about 40 % slower (measurements:
 * docs/architecture/parallel-work.md, "Gates side by side").
 */
export function defaultWorkers(cores) {
  return Math.max(2, Math.floor(cores / 2));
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
        error: `${WORKERS_ENV}=${JSON.stringify(value)} is not a positive whole number of vitest workers; set it to one (for example ${WORKERS_ENV}=2) or unset it for the default (${defaultWorkers(cores)} on this machine, vitest's own in CI)`,
      };
    }
    return { args: [`--maxWorkers=${value}`] };
  }
  if (env.GITHUB_ACTIONS === "true") return { args: [] };
  return { args: [`--maxWorkers=${defaultWorkers(cores)}`] };
}

/** The `test` check's whole vitest argument list: `{ args }` or `{ error }` (`workerArgs`). */
export function vitestArgs(env, cores) {
  const workers = workerArgs(env, cores);
  if (workers.error) return workers;
  return { args: ["run", ...VITEST_CONFIG, ...workers.args, "--reporter=dot"] };
}
