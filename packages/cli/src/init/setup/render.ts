import {
  GATE_CONFIG_PATH,
  GateConfigError,
  GateWorkflowError,
  InitGateError,
  PolicyError,
  RATCHET_ESLINT_CONFIG_PATH,
  configRowChecks,
  initialGateConfig,
  initialPolicy,
  lintPresetsAt,
  onOneLine,
  planEditHook,
  planStopHook,
  ratchetEslintConfig,
  renderGateWorkflow,
  renderPullRequestTemplate,
} from "@aletha/core";
import type {
  InitialGateInput,
  LintPreset,
  SarifStep,
  StopHookHarness,
  StopHookPlan,
} from "@aletha/core";
import { DEFAULT_POLICY_PATH } from "../../policy/index.ts";
import { OWN_RULES_ID, agentsMd, agentsTextInput } from "./agents-text.ts";
import type { AgentsTextInput } from "./agents-text.ts";
import { boundariesPlan } from "./electron.ts";
import { entryNames, inspect } from "./files.ts";
import type { InitInputs } from "./inputs.ts";
import { keptRows } from "./rule-table.ts";

export const POLICY_PATH = DEFAULT_POLICY_PATH;
export const WORKFLOW_PATH = ".github/workflows/aletha.yml";
export const AGENTS_PATH = "AGENTS.md";
export const PR_TEMPLATE_PATH = ".github/pull_request_template.md";
/** The ESLint plugin the ratchet config imports: the npm package `eslint-plugin-aletha` (#652). */
export const PLUGIN = "eslint-plugin-aletha";

/** Why the policy cannot be rendered: no repository name is known. */
export const REPO_UNKNOWN =
  "the repository's name on GitHub is not known (the remote origin of this folder names none): pass --repo <owner>/<repo>";

/**
 * A file `init` renders from a template: its path, and its text by `render`, which reads nothing
 * that is at the path. `render` throws the refusal of its planner (see `issuesOf`).
 */
export interface Rendering {
  readonly path: string;
  readonly render: () => string;
}

/** The issue lines of a planner's or reader's refusal; any other error is thrown on. */
export function issuesOf(error: unknown): readonly string[] {
  const refusal =
    error instanceof InitGateError ||
    error instanceof GateWorkflowError ||
    error instanceof PolicyError ||
    error instanceof GateConfigError;
  if (!refusal) throw error;
  return error.issues.map(onOneLine);
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** The policy for the repository `repo`; `init` and `update` refuse a null one before (`REPO_UNKNOWN`). */
export function policyRendering({ repo }: InitInputs): Rendering {
  return { path: POLICY_PATH, render: () => json(initialPolicy({ repo: repo ?? "" })) };
}

/**
 * The lint presets (`lintPresetsAt`) of the detected build tools whose lockfile has no rival, in
 * the detection's order: a tool that gets no gate row gets no linter either.
 */
export function lintPresets({ detection, rootEntries }: InitInputs): LintPreset[] {
  const tools = detection.buildTools.flatMap(({ value, rival }) => (rival ? [] : [value]));
  return lintPresetsAt(tools, rootEntries);
}

/**
 * Aletha's own rules (`aletha rules`) as a SARIF step of the CLI `cli`: `static`, as ast-grep
 * parses the files and runs no code of the repository; admitted on `.aletha/gate.json`, which
 * holds the CLI line and so the pinned version that brings new rules (on a root with
 * `package.json` the ESLint row's admission adds the manifest and lockfiles that pin it there).
 */
function ownRulesStep(cli: string): SarifStep {
  return {
    id: OWN_RULES_ID,
    run: `${cli} rules --out {reports}${OWN_RULES_ID}.sarif`,
    phase: "static",
    admission: [GATE_CONFIG_PATH],
  };
}

/**
 * The ratchet's SARIF steps: each lint preset's (`lintPresets`), then on a root with a build tool
 * other than JavaScript's one step of Aletha's own rules, which cover every language at once. A
 * JavaScript-only root gets them from the ESLint plugin's presets instead.
 */
export function ratchetSteps(inputs: InitInputs): SarifStep[] {
  const presets = lintPresets(inputs).flatMap(({ steps }) => steps);
  if (inputs.detection.buildTools.length === 0) return presets;
  return [...presets, ownRulesStep(inputs.cli)];
}

/**
 * What `initialGateConfig` is given: each detected build tool's row, then the rows of the tools
 * the root configures (`configRowChecks`), the ratchet's SARIF steps (`ratchetSteps`), and on a
 * root with `package.json` the script rows and ESLint. A tool whose lockfile has a rival gets no
 * row nor preset: which one stays is a next step (`rivalsStep`).
 */
function gateInput(inputs: InitInputs, ruleTable: boolean): InitialGateInput {
  const { cli, javascript, detection, rootEntries } = inputs;
  const buildChecks = [
    ...detection.buildTools.flatMap(({ check, rival }) => (rival ? [] : [check])),
    ...configRowChecks(detection.buildTools, rootEntries),
  ];
  const sarifSteps = ratchetSteps(inputs);
  if (javascript === null) return { cli, typescript: false, buildChecks, sarifSteps, ruleTable };
  const { scripts, eslint, typescript, presets } = javascript;
  const boundaries = boundariesPlan(javascript.electron, cli);
  return {
    ...{ cli, scripts, eslint, typescript, presets, buildChecks, sarifSteps, ruleTable },
    ...(boundaries === null ? {} : { boundaries: boundaries.row }),
  };
}

/** The first gate config; `ruleTable`: `AGENTS.md` holds the enforcement table after the run. */
export function gateConfigRendering(inputs: InitInputs, ruleTable: boolean): Rendering {
  return {
    path: GATE_CONFIG_PATH,
    render: () => json(initialGateConfig(gateInput(inputs, ruleTable))),
  };
}

/**
 * The configs of the static guardrails: the ESLint config on a root with `package.json`, the
 * configs of each lint preset (`lintPresets`), each path once, and the process boundaries of an
 * Electron repository.
 */
export function ratchetRendering(inputs: InitInputs): Rendering[] {
  const { javascript } = inputs;
  const files = lintPresets(inputs).flatMap(({ configs }) => configs);
  const configs = new Map(files.map(({ path, text }) => [path, text]));
  const presets = [...configs].map(([path, text]) => ({ path, render: () => text }));
  if (javascript === null) return presets;
  const render = () =>
    ratchetEslintConfig({
      presets: javascript.presets,
      typescript: javascript.typescript,
      plugin: PLUGIN,
    });
  const boundaries = boundariesPlan(javascript.electron, inputs.cli);
  return [
    { path: RATCHET_ESLINT_CONFIG_PATH, render },
    ...presets,
    ...(boundaries === null ? [] : [{ path: boundaries.path, render: () => boundaries.text }]),
  ];
}

/**
 * The workflow only for a repository on GitHub Actions; any other gets it from `gate workflow`.
 * Its judge sets up the toolchains of the detected build tools from the root's names, as
 * `gate workflow --root` renders them; a tool whose lockfile has a rival gets none, as it gets no
 * gate row (the stale lockfile's install would fail the job before the gate). Without an install
 * (no `package.json`) the judge installs no npm dependencies.
 */
export function workflowRendering(inputs: InitInputs): Rendering[] {
  const { detection, cli, javascript, browsers, rootEntries } = inputs;
  if (detection.ci.value !== "github-actions") return [];
  const buildTools = detection.buildTools.flatMap(({ value, rival }) => (rival ? [] : [value]));
  const render = () =>
    renderGateWorkflow({
      cli,
      install: javascript?.install,
      browsers: browsers ?? undefined,
      buildTools,
      rootEntries,
    });
  return [{ path: WORKFLOW_PATH, render }];
}

/** The names GitHub reads a template by, in any case: one file, or a folder of several. */
const PR_TEMPLATE_NAME = /^pull_request_template(?:\.(?:md|txt))?$/i;

/**
 * The pull-request template of the repository at `root`, in any place GitHub reads one: the root,
 * `docs/` and `.github/`, as a file or as a folder of templates; null when there is none.
 */
export function ownPullRequestTemplate(root: string): string | null {
  for (const folder of [".github", "", "docs"]) {
    const name = entryNames(root, folder).find((entry) => PR_TEMPLATE_NAME.test(entry));
    if (name !== undefined) return folder === "" ? name : `${folder}/${name}`;
  }
  return null;
}

/**
 * Aletha's pull-request template, unless the repository is on GitLab, which reads none there, has
 * one of its own elsewhere, or its `.github` is no real folder: nothing is written through a link, and a template is no reason to
 * refuse a set-up that needs nothing else there.
 */
export function pullRequestRendering(root: string, { cli, detection }: InitInputs): Rendering[] {
  if (detection.ci.value === "gitlab-ci") return [];
  const own = ownPullRequestTemplate(root);
  const { kind } = inspect(root, ".github");
  if ((own !== null && own !== PR_TEMPLATE_PATH) || !["absent", "folder"].includes(kind)) return [];
  return [{ path: PR_TEMPLATE_PATH, render: () => renderPullRequestTemplate({ cli }) }];
}

/** Whether `AGENTS.md` holds the table, and the gate config at the root stays as it is. */
export interface AgentsPlan {
  readonly ruleTable: boolean;
  readonly keepsGate: boolean;
}

/**
 * What the `AGENTS.md` text is made from; its rules name the planned gate rows, of which a gate
 * config the repository keeps may lack some (`keptRows`).
 */
export function agentsText(
  root: string,
  inputs: InitInputs,
  { ruleTable, keepsGate }: AgentsPlan,
): AgentsTextInput {
  const planned = initialGateConfig(gateInput(inputs, ruleTable)).checks.map(({ id }) => id);
  const rows = keepsGate ? keptRows(root, planned) : planned;
  const [presets, steps] = [lintPresets(inputs), ratchetSteps(inputs)];
  return agentsTextInput({ ...inputs, presets, steps, rows, hasTable: false });
}

export function agentsRendering(root: string, inputs: InitInputs, keepsGate: boolean): Rendering {
  const plan = { ruleTable: true, keepsGate };
  return { path: AGENTS_PATH, render: () => agentsMd(agentsText(root, inputs, plan)) };
}

/**
 * Whether the planned gate has a row with an `edit` command: only on a root with `package.json`,
 * whose `ratchet` row has one. Without such a row an edit hook would start the CLI on every edit
 * to run nothing, so none is wired.
 */
export function hasEditRows({ javascript }: InitInputs): boolean {
  return javascript !== null;
}

/** A harness's hook file to plan: the CLI it calls, and whether the gate has edit rows. */
export interface HookWiring {
  readonly harness: StopHookHarness;
  readonly cli: string;
  readonly editRows: boolean;
}

/**
 * The hook file of `harness` for the text that is there (`existing`, null for none): the stop hook
 * by `planStopHook`, and with edit rows the edit hook by `planEditHook` on top, both in the one
 * file. Without edit rows omp's module is written without its edit handler. Throws `InitHookError` for a file it cannot merge.
 */
export function planHooks(wiring: HookWiring, existing: string | null): StopHookPlan {
  const { harness, cli, editRows } = wiring;
  const stop = planStopHook({ harness, cli, existing, withEdit: editRows });
  if (!editRows) return stop;
  return planEditHook({ harness, cli, existing: stop.content });
}
