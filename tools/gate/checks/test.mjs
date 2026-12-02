// The `test` row of `.aletha/gate.json` (#393, Stage 0's check before), phase `exec`: the judged
// tree's own vitest over its `vitest.config.ts`, with the worker cap of `test-workers.mjs`; a bad
// `ALETHA_TEST_WORKERS` is red before vitest starts. The row runs this file of the judge
// (`$ALETHA_GATE_JUDGE`), so a judged tree that rewrites it is still judged by its tests.
// Usage: node tools/gate/checks/test.mjs --root <dir>
import { availableParallelism } from "node:os";
import { vitestArgs } from "./test-workers.mjs";
import { main, runTool } from "./tool.mjs";

main("test.mjs", (root) => {
  const vitest = vitestArgs(process.env, availableParallelism());
  if (vitest.error !== undefined) return { green: false, output: vitest.error };
  return runTool("vitest", vitest.args, root);
});
