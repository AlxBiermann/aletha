import { GATE_CONFIG_PATH } from "@aletha/core";
import type { FileStateName } from "@aletha/core";
import type { InitOptions } from "../setup/inputs.ts";
import { missingGroupLines, missingTableRowLines, unrecordedLines } from "./open-steps.ts";
import { planUpdate } from "./plan.ts";
import type { UpdatePlan, UpdateResult } from "./plan.ts";
import { writeUpdate } from "./write.ts";

/** `update`'s options: `init`'s, and `--check`. */
export interface UpdateOptions extends InitOptions {
  /** Write nothing; exit 1 when a path is behind. */
  readonly check?: boolean;
}

const STATES: readonly FileStateName[] = [
  "current",
  "will be replaced",
  "changed locally",
  "deleted locally",
  "will be created",
];

/** What `update --check` prints for a plan: each path's state, the counts, and what is behind. */
function report(plan: UpdatePlan): UpdateResult {
  const { states, verifyLines } = plan;
  const missing = missingGroupLines(plan);
  const counts = STATES.map(
    (state) => `${String(states.filter((item) => item.state === state).length)} ${state}`,
  );
  const behind = states
    .filter(({ behind, path }) => behind || (missing.length > 0 && path === GATE_CONFIG_PATH))
    .map((item) => item.path);
  const last =
    behind.length === 0 ? "update: nothing is behind" : `update: behind: ${behind.join(", ")}`;
  return {
    code: behind.length === 0 ? 0 : 1,
    out: [
      ...states.map(({ state, path }) => `${state}: ${path}`),
      ...verifyLines,
      ...unrecordedLines(plan),
      ...missing,
      ...missingTableRowLines(plan),
      `update: ${counts.join(", ")}`,
      last,
    ],
    err: [],
  };
}

/**
 * `aletha update`: per file `init` writes from a template, where it stands against what this
 * Aletha renders for the repository at `options.root`. With `check` it writes nothing and exits 1
 * when a path is behind; without, it writes what nobody changed and shows what was changed
 * (`writeUpdate`). A refused run writes nothing.
 */
export function runUpdate(options: UpdateOptions): UpdateResult {
  const plan = planUpdate(options);
  if ("code" in plan) return plan;
  return options.check === true ? report(plan) : writeUpdate(plan);
}
