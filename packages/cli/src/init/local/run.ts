import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { detectRepo, detectionLines } from "@aletha/core";
import { LocalError, localFolder, workTreeTop } from "../../local/index.ts";
import type { LocalOptions } from "../../local/index.ts";
import { readRepoFacts } from "../detect.ts";
import { applyPlan } from "../setup/apply.ts";
import { resolveInputs } from "../setup/inputs.ts";
import type { InitInputs, InitOptions } from "../setup/inputs.ts";
import type { Action } from "../setup/plan.ts";
import { POLICY_PATH } from "../setup/render.ts";
import type { InitResult } from "../setup/run.ts";
import { resolveBase } from "./base.ts";
import { planLocal } from "./plan.ts";
import { localNextSteps } from "./steps.ts";

/** The options of `aletha init --local`; `repo` and `harness` are refused with it. */
export interface LocalInitOptions extends InitOptions {
  readonly base?: string;
}

/** The CLI line without `--cli`: no manifest is changed, so the CLI is a global install. */
const GLOBAL_CLI = "aletha";
const NOTHING_WRITTEN = "init: nothing was written";

/** Where `init --local` writes and what with, or the problems that stop it. */
interface Target {
  readonly folder: string;
  readonly base: string;
}

/**
 * `path` with every folder that exists resolved to its real path, in the case the file system
 * stores (`native`: on a case-insensitive one a differently cased path names the same folder),
 * the rest appended as it is: the local folder need not exist yet.
 */
function realPathOf(path: string): string {
  const rest: string[] = [];
  let existing = path;
  while (!existsSync(existing) && dirname(existing) !== existing) {
    rest.unshift(basename(existing));
    existing = dirname(existing);
  }
  return join(realpathSync.native(existing), ...rest);
}

/** Why the local folder `folder` cannot be used for the work tree `top`: it lies inside it. */
function insideProblem(top: string, folder: string): string | null {
  const real = realPathOf(folder);
  const tree = realpathSync.native(top);
  if (real !== tree && !real.startsWith(`${tree}${sep}`)) return null;
  return `the local folder ${folder} lies inside the work tree, which init --local leaves unchanged: set ALETHA_HOME to an absolute path outside ${top}`;
}

/** The problems of options that `init --local` does not take. */
function optionProblems({ repo, harness }: LocalInitOptions): string[] {
  return [
    ...(repo === undefined
      ? []
      : [
          "--repo: init --local names no GitHub repository: the local policy has no board; leave --repo out",
        ]),
    ...(harness === undefined
      ? []
      : [
          "--harness: init --local writes no hook file: it prints the hook commands for your harness's user-level hooks; leave --harness out",
        ]),
  ];
}

/**
 * The local folder and base for `root`, which must be the top folder of a git work tree without
 * `.aletha/policy.json`; or the problems, one line each.
 */
function target(
  root: string,
  base: string | undefined,
  local: LocalOptions,
): Target | { readonly problems: readonly string[] } {
  try {
    const top = workTreeTop(root, local);
    if (realpathSync.native(root) !== realpathSync.native(top)) {
      return {
        problems: [
          `--root ${root}: is not the top folder of its git work tree (${top}): run init --local there`,
        ],
      };
    }
    if (existsSync(join(top, POLICY_PATH))) {
      return {
        problems: [
          `this repository keeps its Aletha files in its work tree (${POLICY_PATH}); local mode is for a repository without them`,
        ],
      };
    }
    const folder = localFolder(top, local);
    const inside = insideProblem(top, folder);
    if (inside !== null) return { problems: [inside] };
    const resolved = resolveBase(top, base, local.env ?? process.env);
    return "problem" in resolved ? { problems: [resolved.problem] } : { folder, ...resolved };
  } catch (error) {
    if (!(error instanceof LocalError)) throw error;
    return { problems: [error.message] };
  }
}

/** Step 1 and the inputs: the detection lines and what `resolveInputs` makes of them. */
function detect(
  options: LocalInitOptions,
  root: string,
): { readonly out: string[]; readonly resolved: ReturnType<typeof resolveInputs> } | InitResult {
  const reading = readRepoFacts(root);
  const detected = "facts" in reading ? detectRepo(reading.facts) : reading;
  if (!("facts" in reading) || !("detection" in detected)) {
    const problems = "problems" in detected ? detected.problems : [];
    return { code: 1, out: [], err: problems.map((problem) => `init: ${problem}`) };
  }
  const source = {
    root,
    detection: detected.detection,
    packageJson: reading.facts.packageJson?.json,
    entries: reading.facts.entries,
  };
  return {
    out: detectionLines(detected.detection),
    resolved: resolveInputs({ cli: options.cli ?? GLOBAL_CLI }, source),
  };
}

/** Steps 1 to 3: the detection lines, then the inputs and the target, or every problem. */
function prepare(
  options: LocalInitOptions,
  root: string,
  local: LocalOptions,
): { readonly out: string[]; readonly inputs: InitInputs; readonly target: Target } | InitResult {
  const detected = detect(options, root);
  if ("code" in detected) return detected;
  const { out, resolved } = detected;
  const where = target(root, options.base, local);
  const problems = [
    ...optionProblems(options),
    ...("problems" in resolved ? resolved.problems : []),
    ...("problems" in where ? where.problems : []),
  ];
  if ("problems" in resolved || "problems" in where || problems.length > 0) {
    return { code: 1, out, err: [...problems.map((line) => `init: ${line}`), NOTHING_WRITTEN] };
  }
  return { out, inputs: resolved.inputs, target: where };
}

function count(actions: readonly Action[], change: Action["change"]): string {
  return `${String(actions.filter((action) => action.change === change).length)} ${change}`;
}

/**
 * `aletha init --local`: sets the repository at `options.root` up in its local folder (`<home>/
 * <key>`, `localFolder`) and changes nothing in its work tree or `.git`. It detects as `init`
 * does, refuses before anything is written, plans every path in the local folder with `init`'s
 * rules, then creates the folder (and `ALETHA_HOME`) when missing and writes. `local` carries the
 * environment and the home folder, so no test touches the real one.
 */
export function runInitLocal(options: LocalInitOptions, local: LocalOptions = {}): InitResult {
  const root = options.root ?? ".";
  const started = prepare(options, root, local);
  if ("code" in started) return started;
  const { out, inputs, target: where } = started;
  const { folder, base } = where;
  const plan = planLocal(folder, inputs, base);
  if (plan.problems.length > 0) {
    const err = plan.problems.map((problem) => `init: ${folder}/${problem}`);
    return { code: 1, out, err: [...err, NOTHING_WRITTEN] };
  }
  out.push(`local folder: ${folder}`);
  mkdirSync(folder, { recursive: true });
  const { done, failure } = applyPlan(folder, plan.actions);
  out.push(...done.map((action) => `${action.change}: ${action.path}`));
  if (failure !== null) {
    const stopped = `init: stopped after ${String(done.length)} of ${String(plan.actions.length)} paths; the paths reported above stay as written: run again after the fix`;
    return { code: 1, out, err: [`init: ${folder}/${failure}`, stopped] };
  }
  out.push(
    `init: ${count(done, "created")}, ${count(done, "updated")}, ${count(done, "kept")}`,
    "next:",
    ...localNextSteps(inputs.cli, folder),
  );
  return { code: 0, out, err: [] };
}
