// The `test` row's vitest arguments (#200; `test.mjs` since #393). Since #670 the row passes no
// worker cap: its machine-wide lock (test-lock.mjs) keeps the suites of several gates from running
// side by side, so the one that runs takes vitest's own number of workers, one less than the cores.
// `ALETHA_TEST_WORKERS` overrides that, in and outside CI. Pure; the caller passes the environment.

/** The one override: a positive whole number of vitest workers, used in and outside CI. */
export const WORKERS_ENV = "ALETHA_TEST_WORKERS";

const VITEST_CONFIG = ["--config", "vitest.config.ts"];

/**
 * The `--maxWorkers` arguments: `{ args }`, empty without an override, or `{ error }` for an
 * override that is not a positive whole number.
 */
export function workerArgs(env) {
  const value = env[WORKERS_ENV];
  if (value === undefined) return { args: [] };
  if (!/^[1-9][0-9]*$/.test(value)) {
    return {
      error: `${WORKERS_ENV}=${JSON.stringify(value)} is not a positive whole number of vitest workers; set it to one (for example ${WORKERS_ENV}=2) or unset it for vitest's own number, one less than the cores`,
    };
  }
  return { args: [`--maxWorkers=${value}`] };
}

/** The `test` check's whole vitest argument list: `{ args }` or `{ error }` (`workerArgs`). */
export function vitestArgs(env) {
  const workers = workerArgs(env);
  if (workers.error) return workers;
  return { args: ["run", ...VITEST_CONFIG, ...workers.args, "--reporter=dot"] };
}
