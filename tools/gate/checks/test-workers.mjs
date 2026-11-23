// The `test` check's vitest arguments (#200, #281). Several worktrees run the gate on one machine
// at once; vitest alone starts cores - 1 workers per run, so four gates start four times the cores
// and tests that spawn `git` or `node` time out. Outside CI the check caps the workers at half the
// cores (at least 2). In CI the VM runs one suite, and vitest's default left one of the runner's
// two cores idle, so there the check passes every core (at least 2). `TRELLIS_TEST_WORKERS`
// overrides both. Pure; the caller passes the environment and the core count
// (`os.availableParallelism()`, which respects cgroup limits).

/** The one override: a positive whole number of vitest workers, used in and outside CI. */
export const WORKERS_ENV = "TRELLIS_TEST_WORKERS";

const VITEST_CONFIG = ["--config", "vitest.config.ts"];

/**
 * The worker cap for `cores` cores outside CI: half of them, at least 2. Two gates fill the cores;
 * from two gates at once the slowest test took a third to a half less time than uncapped, while
 * each suite is faster only from four gates on, and alone about 40 % slower (measurements:
 * docs/architecture.md, "Gates side by side").
 */
export function defaultWorkers(cores) {
  return Math.max(2, Math.floor(cores / 2));
}

/** The worker count in CI: every core, at least 2 (#281; measurement: docs/architecture.md). */
export function ciWorkers(cores) {
  return Math.max(2, cores);
}

/**
 * The default worker count: `ciWorkers` in CI (`GITHUB_ACTIONS=true`, as `tools/lib/git.mjs`
 * detects it; `CI=true` is set in agent shells too), `defaultWorkers` elsewhere.
 */
function environmentWorkers(env, cores) {
  return env.GITHUB_ACTIONS === "true" ? ciWorkers(cores) : defaultWorkers(cores);
}

/**
 * The worker count: `{ workers }`, the override if set, else the environment's default, or
 * `{ error }` for an override that is not a positive whole number.
 */
export function workerCount(env, cores) {
  const value = env[WORKERS_ENV];
  if (value === undefined) return { workers: environmentWorkers(env, cores) };
  if (/^[1-9][0-9]*$/.test(value)) return { workers: Number(value) };
  return {
    error: `${WORKERS_ENV}=${JSON.stringify(value)} is not a positive whole number of vitest workers; set it to one (for example ${WORKERS_ENV}=2) or unset it for the default (${environmentWorkers(env, cores)} here: half the cores outside CI, every core in CI, at least 2)`,
  };
}

/**
 * The `test` check's whole vitest argument list and its worker count: `{ args, workers }` or
 * `{ error }` (`workerCount`).
 */
export function vitestArgs(env, cores) {
  const count = workerCount(env, cores);
  if (count.error) return count;
  const args = ["run", ...VITEST_CONFIG, `--maxWorkers=${count.workers}`, "--reporter=dot"];
  return { args, workers: count.workers };
}

/**
 * What `--durations` adds to the `test` check's line, so a CI log says how many workers ran on
 * how many cores: `2 cores, --maxWorkers=2`.
 */
export function workersDetail(cores, workers) {
  return `${cores} ${cores === 1 ? "core" : "cores"}, --maxWorkers=${workers}`;
}
