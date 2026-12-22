import {
  GATE_CONFIG_PATH,
  GATE_GROUPS,
  METRICS_WORKFLOW_PATH,
  STOP_HOOK_HARNESSES,
  gateGroupName,
  ratchetCommands,
  ratchetDependencies,
  stopHookPath,
} from "@aletha/core";
import type { SarifStep } from "@aletha/core";
import packageJson from "../../../package.json" with { type: "json" };
import { TRACKED_SKILLS, skillPath } from "../../verify-skill/index.ts";
import { agentsSection } from "./agents-text.ts";
import { boundariesPackages, unknownLayoutStep } from "./electron.ts";
import { SKILLS, inspect, verifySkills } from "./files.ts";
import { missingGroups } from "./groups.ts";
import type { InitInputs } from "./inputs.ts";
import { CLAUDE_SKILLS_PATH } from "./plan.ts";
import type { Action, Note } from "./plan.ts";
import {
  AGENTS_PATH,
  PLUGIN,
  agentsText,
  hasEditRows,
  ownPullRequestTemplate,
  ratchetSteps,
} from "./render.ts";
import { presentRuleTable, ruleTableStep } from "./rule-table.ts";

const BASELINE = ".aletha/baseline.json";
const PINNED_PLUGIN = `${PLUGIN}@${packageJson.version}`;
/** The check runs `gate publish` creates, and the job that is red on every red static row. */
const CHECK_RUNS = `${GATE_GROUPS.map(gateGroupName).join(", ")} and aletha/judge`;

/** What the next steps are derived from: the root after the run, the inputs, and what the run did. */
export interface StepsInput {
  readonly root: string;
  readonly inputs: InitInputs;
  readonly actions: readonly Action[];
  readonly notes: readonly Note[];
}

/** One step: its first line, then lines printed below it as they are (a command, a paragraph). */
type Step = readonly [string, ...string[]];

/** `word` as one word of a POSIX shell command. */
export function quote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** Compare the declared release (or a simple range's floor), not a lockfile resolution or tag. */
function olderPlugin(spec: unknown): boolean {
  if (typeof spec !== "string") return false;
  const [, release, prerelease] =
    /^(?:[~^=]|>=)?\s*v?(\d+\.\d+\.\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(spec.trim()) ?? [];
  if (release === undefined) return false;
  const order = release.localeCompare(packageJson.version, "en", { numeric: true });
  return order < 0 || (order === 0 && prerelease !== undefined);
}

/**
 * What `package.json` declares for the package `name`, undefined without it. Detection validated the
 * manifest, but the next steps see the root after the writes.
 */
function declared(root: string, name: string): unknown {
  const entry = inspect(root, "package.json");
  if (entry.kind !== "file") return undefined;
  try {
    const manifest = JSON.parse(entry.text) as {
      devDependencies?: Record<string, unknown>;
      dependencies?: Record<string, unknown>;
    };
    return manifest.devDependencies?.[name] ?? manifest.dependencies?.[name];
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

/**
 * The CLI's own package, when the repository runs it the package manager's way (`pnpm exec aletha`,
 * the default) and the manifest does not have it: every command `init` writes needs it.
 */
function cliInstall(root: string, { cli, javascript }: InitInputs): string[] {
  if (cli !== javascript?.eslint.replace(/eslint$/, "aletha")) return [];
  return declared(root, "aletha") === undefined ? [`aletha@${packageJson.version}`] : [];
}

/** The CLI, ESLint and the plugin with `package.json`, then only linters that need a separate install. */
function linterInstalls(
  { root, inputs }: StepsInput,
  steps: readonly SarifStep[],
  update: boolean,
): string[] {
  const { javascript } = inputs;
  const linters = steps.flatMap(({ id, install }) =>
    install === undefined ? [] : [`${id} with ${install}`],
  );
  if (javascript === null) return linters;
  const packages = [...cliInstall(root, inputs), "eslint"];
  if (!update) packages.push(PINNED_PLUGIN);
  packages.push(...ratchetDependencies(javascript), ...boundariesPackages(javascript.electron));
  const kind = packages.length === 1 ? "a dev dependency" : "dev dependencies";
  return [`${packages.join(", ")} as ${kind}`, ...linters];
}

/**
 * Baseline mode needs the ratchet's linters, which `init` does not install (`linterInstalls`),
 * and the first baseline, over every step of the ratchet (`ratchetSteps`). A root without
 * `package.json` and without a build tool has no ratchet, so no such step.
 */
function baselineStep(input: StepsInput): Step[] {
  const { root, inputs } = input;
  const { cli, javascript } = inputs;
  const sarifSteps = ratchetSteps(inputs);
  if (javascript === null && sarifSteps.length === 0) return [];
  const update = javascript !== null && olderPlugin(declared(root, PLUGIN));
  const upgrade = `Update to ${PINNED_PLUGIN}`;
  if (inspect(root, BASELINE).kind !== "absent") {
    return update ? [[`${upgrade} (init changes no manifest).`]] : [];
  }
  const eslint = javascript === null ? {} : { eslint: javascript.eslint };
  const installs = linterInstalls(input, sarifSteps, update);
  const install = update ? `${upgrade} and install` : "Install";
  const create =
    installs.length === 0
      ? "Create"
      : `${install} ${installs.join(" and ")} (init changes no manifest), then create`;
  return [
    [
      `${create} the baseline and commit ${BASELINE}:`,
      ratchetCommands({ cli, ...eslint, sarifSteps }).init,
    ],
  ];
}

/** The `verify-<app>` skill is the generator skill's to write; the CLI checks what it wrote. */
function verifyStep({ root, inputs }: StepsInput): Step {
  const [skill] = verifySkills(root);
  const lint = `${inputs.cli} verify lint ${SKILLS}/${skill ?? "verify-<app>"} --require-verified`;
  if (skill !== undefined)
    return [`Check that ${SKILLS}/${skill} has a recorded passing run:`, lint];
  return [
    `Run the \`create-verification-skill\` skill in your harness: it writes ${SKILLS}/verify-<app> and drives the app once. Then check the result:`,
    lint,
  ];
}

function harnessStep({ inputs }: StepsInput): Step[] {
  if (inputs.harnesses.length > 0) return [];
  return [
    [
      `No harness is wired, so nothing holds a session on a red gate. Wire one (${STOP_HOOK_HARNESSES.join(", ")}):`,
      `${inputs.cli} init --harness <name>`,
    ],
  ];
}

/**
 * The check runs come from the workflow: written for GitHub Actions, the user's to place otherwise.
 * A root without `package.json` has no install for it; a root with build tools names itself with
 * `--root .`, so the command renders their toolchain steps as `init` would have written them.
 */
function workflowStep({ inputs }: StepsInput): Step {
  const { cli, javascript, browsers, detection } = inputs;
  if (detection.ci.value === "github-actions") {
    return [
      `Once .github/workflows/aletha.yml is on the default branch, make ${CHECK_RUNS} required checks in the branch ruleset.`,
    ];
  }
  const installWords = javascript === null ? "" : ` --install ${quote(javascript.install)}`;
  const browserWords = browsers === null ? "" : ` --browsers ${quote(browsers)}`;
  const rootWords = detection.buildTools.length === 0 ? "" : " --root .";
  return [
    `No GitHub Actions workflow was found, so none was written. The required checks ${CHECK_RUNS} need this workflow as .github/workflows/aletha.yml:`,
    `${cli} gate workflow --cli ${quote(cli)}${installWords}${browserWords}${rootWords}`,
  ];
}

/** One step per published group without a check: what to change in the gate config `init` kept. */
function groupSteps({ root }: StepsInput): Step[] {
  return missingGroups(root).map(({ group, fix }) => [
    `No check of ${GATE_CONFIG_PATH} is in the group ${group}, so ${gateGroupName(group)} fails on every pull request. init keeps your file; under its checks:`,
    fix,
  ]);
}

/** The daily metrics run, on GitHub Actions only: `init` writes no second workflow by itself. */
function metricsStep({ root, inputs }: StepsInput): Step[] {
  const { cli, javascript, detection } = inputs;
  if (detection.ci.value !== "github-actions") return [];
  if (inspect(root, METRICS_WORKFLOW_PATH).kind !== "absent") return [];
  const installWords = javascript === null ? "" : ` --install ${quote(javascript.install)}`;
  return [
    [
      `For the daily metrics of the default branch as CSV and JSON, which the maturity levels read too, save this workflow as ${METRICS_WORKFLOW_PATH}:`,
      `${cli} metrics workflow --cli ${quote(cli)}${installWords}`,
    ],
  ];
}

/**
 * Rival lockfiles next to one manifest leave their tools' gate row undecided: init wrote none. On
 * a root without `package.json` the detection refuses them, so they never get here.
 */
function rivalsStep({ inputs }: StepsInput): Step[] {
  const { detection } = inputs;
  if (!detection.packageJson || detection.rivalLockfiles === null) return [];
  const { rivalLockfiles, buildTools } = detection;
  const rows = buildTools.filter((tool) => tool.rival).map(({ check }) => JSON.stringify(check));
  return [
    [
      `${rivalLockfiles}, then add the remaining tool's row to the checks of .aletha/gate.json, after the script rows (init wrote neither), one of:`,
      ...rows,
    ],
  ];
}

function noteSteps({ root, inputs, notes }: StepsInput): Step[] {
  const steps: Step[] = [];
  if (notes.includes("agents-kept")) {
    const hasTable = presentRuleTable(root) === true;
    const text = agentsText(root, inputs, { ruleTable: hasTable, keepsGate: true });
    const update = `Then \`${inputs.cli} update\` adds the gate row that keeps the table between its two markers current.`;
    steps.push([
      `${AGENTS_PATH} is yours and was not touched. Add this to it:`,
      "",
      ...agentsSection({ ...text, hasTable }),
      ...(hasTable ? [] : ["", update]),
    ]);
  }
  if (notes.includes("claude-skills-kept")) {
    steps.push([
      `${CLAUDE_SKILLS_PATH} is a folder of your own and was not touched; Claude Code reads skills only from it. Link each skill under ${SKILLS} there, starting with:`,
      ...TRACKED_SKILLS.map(
        (name) => `ln -s ../../${skillPath(name)} ${CLAUDE_SKILLS_PATH}/${name}`,
      ),
    ]);
  }
  if (notes.includes("pr-template-kept")) {
    steps.push([
      `${ownPullRequestTemplate(root) ?? "The pull-request template"} is yours and was not touched. Have it ask for the proofs, the output of:`,
      `${inputs.cli} evidence summary`,
    ]);
  }
  return steps;
}

function commitStep({ actions }: StepsInput): Step[] {
  const written = actions.filter((action) => action.change !== "kept");
  if (written.length === 0) return [];
  return [
    [
      "Commit what init wrote:",
      `git add ${written.map((action) => action.path).join(" ")} && git commit -m "chore: set up aletha"`,
    ],
  ];
}

/** The gate step; `ratchet` is red too where init planned it: with `package.json` or a build tool. */
function gateStep({ inputs }: StepsInput): Step {
  const red =
    inputs.javascript === null && ratchetSteps(inputs).length === 0
      ? "Until the verify skill exists, feature-map and map-drift are red"
      : "Until the baseline and the verify skill exist, ratchet, feature-map and map-drift are red";
  const boundaries = inputs.javascript?.electron?.sources
    ? "Until dependency-cruiser is installed, boundaries is red. "
    : "";
  return [`Run the gate. ${boundaries}${red}, each with its fix:`, `${inputs.cli} gate run`];
}

/**
 * One line per wired harness, after the paths: which hooks its file holds. On a root without
 * `package.json` no gate row takes edited files, so no harness gets the edit hook.
 */
export function hookLines(inputs: InitInputs): string[] {
  return inputs.harnesses.map((harness) => {
    const path = stopHookPath(harness);
    if (hasEditRows(inputs)) return `hooks: ${harness}: stop and edit hook in ${path}`;
    return `hooks: ${harness}: stop hook in ${path}; no edit hook: no row of the gate takes edited files`;
  });
}

/**
 * The numbered lines after `next:`: what only the user can do, each with its real command. A step
 * that no longer applies (creating an existing baseline, a wired harness, nothing written) is left out.
 */
export function nextSteps(input: StepsInput): string[] {
  const steps: Step[] = [
    ...baselineStep(input),
    ...unknownLayoutStep(input.inputs.javascript?.electron, input.inputs.cli),
    verifyStep(input),
    ...harnessStep(input),
    workflowStep(input),
    ...groupSteps(input),
    ...ruleTableStep(input.root, input.inputs.cli),
    ...metricsStep(input),
    ...rivalsStep(input),
    ...noteSteps(input),
    ...commitStep(input),
    gateStep(input),
  ];
  return steps.flatMap(([first, ...rest], index) => [
    `${String(index + 1)}. ${first}`,
    ...rest.map((line) => (line === "" ? "" : `   ${line}`)),
  ]);
}
