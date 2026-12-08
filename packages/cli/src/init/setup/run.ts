import { NO_MANIFEST_PROBLEM, detectRepo, detectionLines } from "@aletha/core";
import { readRepoFacts } from "../detect.ts";
import { applyPlan } from "./apply.ts";
import { resolveInputs } from "./inputs.ts";
import type { InitInputs, InitOptions } from "./inputs.ts";
import { planInit } from "./plan.ts";
import type { Action } from "./plan.ts";
import { hookLines, nextSteps } from "./steps.ts";

/** What `aletha init` prints, stdout before stderr, and its exit code. */
export interface InitResult {
  readonly code: 0 | 1;
  readonly out: readonly string[];
  readonly err: readonly string[];
}

const refusals = (problems: readonly string[]): string[] =>
  problems.map((problem) => `init: ${problem}`);

/** Setup's line for a root with no manifest: it names the one manifest setup needs. */
const SETUP_NO_MANIFEST =
  "no package.json at the root: init sets up JavaScript and TypeScript repositories; run it in the folder that holds the package.json";

const NO_PACKAGE_JSON =
  "no package.json at the root: init detects the build tools above but does not set them up yet; it sets up JavaScript and TypeScript repositories, run it in the folder that holds the package.json";

function count(actions: readonly Action[], change: Action["change"]): string {
  return `${String(actions.filter((action) => action.change === change).length)} ${change}`;
}

/**
 * Steps 1 and 2: the detection lines and the inputs, or the refusal with what was printed. A root
 * without `package.json` is detected and printed, then refused: init sets up no build tool yet.
 */
function detectAndResolve(
  options: InitOptions,
  root: string,
): { readonly out: string[]; readonly inputs: InitInputs } | InitResult {
  const reading = readRepoFacts(root);
  const detected = "facts" in reading ? detectRepo(reading.facts) : reading;
  if (!("facts" in reading) || !("detection" in detected)) {
    const problems = "problems" in detected ? detected.problems : [];
    const shown = problems.map((problem) =>
      problem === NO_MANIFEST_PROBLEM ? SETUP_NO_MANIFEST : problem,
    );
    return { code: 1, out: [], err: refusals(shown) };
  }
  const out = detectionLines(detected.detection);
  if (!detected.detection.packageJson) return { code: 1, out, err: refusals([NO_PACKAGE_JSON]) };
  const resolved = resolveInputs(options, {
    root,
    detection: detected.detection,
    packageJson: reading.facts.packageJson?.json,
  });
  if ("problems" in resolved) return { code: 1, out, err: refusals(resolved.problems) };
  return { out, inputs: resolved.inputs };
}

/**
 * `aletha init`: detects the repository at `options.root`, plans every path, and writes only when
 * the whole plan has no problem. The report names each planned path once: `created`, `updated` or
 * `kept`, or `init: <path>: <problem>` when it is refused, and then nothing was written at all.
 */
export function runInit(options: InitOptions): InitResult {
  const root = options.root ?? ".";
  const started = detectAndResolve(options, root);
  if ("code" in started) return started;
  const { out, inputs } = started;
  const plan = planInit(root, inputs);
  if (plan.problems.length > 0) {
    return { code: 1, out, err: [...refusals(plan.problems), "init: nothing was written"] };
  }
  const { done, failure } = applyPlan(root, plan.actions);
  out.push(...done.map((action) => `${action.change}: ${action.path}`));
  if (failure !== null) {
    const stopped = `init: stopped after ${String(done.length)} of ${String(plan.actions.length)} paths; the paths reported above stay as written: run again after the fix`;
    return { code: 1, out, err: [...refusals([failure]), stopped] };
  }
  out.push(
    ...hookLines(inputs.harnesses),
    `init: ${count(done, "created")}, ${count(done, "updated")}, ${count(done, "kept")}`,
    "next:",
    ...nextSteps({ root, inputs, actions: done, notes: plan.notes }),
  );
  return { code: 0, out, err: [] };
}
