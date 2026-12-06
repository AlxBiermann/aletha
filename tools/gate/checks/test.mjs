// The `test` row of `.aletha/gate.json` (#393, Stage 0's check before), phase `exec`: the judged
// tree's own vitest over its `vitest.config.ts`, with the worker arguments of `test-workers.mjs`;
// a bad `ALETHA_TEST_WORKERS` is red before vitest starts. Outside CI the row holds the lock of
// `test-lock.mjs` while vitest runs (#670), so the suites of gates side by side run one after the
// other. The row runs this file of the judge (`$ALETHA_GATE_JUDGE`), so a judged tree that
// rewrites it is still judged by its tests.
// Usage: node tools/gate/checks/test.mjs --root <dir>
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { LOCK_NAME, acquire } from "./test-lock.mjs";
import { vitestArgs } from "./test-workers.mjs";
import { main, runTool } from "./tool.mjs";

main("test.mjs", (root) => {
  const vitest = vitestArgs(process.env, availableParallelism());
  if (vitest.error !== undefined) return { green: false, output: vitest.error };
  // A CI runner runs one gate; `tools/lib/git.mjs` detects CI the same way (`CI=true` is set in
  // agent shells too).
  if (process.env.GITHUB_ACTIONS === "true") return runTool("vitest", vitest.args, root);
  const lock = join(tmpdir(), LOCK_NAME);
  // Said at once and not with the row's output: a row the gate's budget ends while it waits has
  // then named what it waited for.
  const waiting = (holder) =>
    process.stderr.write(
      `test: waiting for the suite of another gate on this machine (lock ${lock}, holder pid ${String(holder ?? "unknown")})\n`,
    );
  const release = acquire(lock, { waiting });
  try {
    return runTool("vitest", vitest.args, root);
  } finally {
    release();
  }
});
