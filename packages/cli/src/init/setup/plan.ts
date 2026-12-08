import {
  CORRECTIONS_PATH,
  GATE_CONFIG_PATH,
  INSTALLED_PATH,
  GateConfigError,
  GateWorkflowError,
  InitGateError,
  InitHookError,
  PolicyError,
  RATCHET_ESLINT_CONFIG_PATH,
  initialGateConfig,
  initialPolicy,
  onOneLine,
  parseGateConfig,
  parsePolicy,
  hasEditHook,
  planEditHook,
  planStopHook,
  presetsForStack,
  ratchetEslintConfig,
  renderGateWorkflow,
} from "@aletha/core";
import type { InitialGateInput, StopHookHarness, StopHookPlan } from "@aletha/core";
import { DEFAULT_POLICY_PATH } from "../../policy/index.ts";
import { agentsMd, agentsTextInput } from "./agents-text.ts";
import { inspect } from "./files.ts";
import type { Entry } from "./files.ts";
import type { InitInputs } from "./inputs.ts";
import { manifestText } from "./installed.ts";

const POLICY_PATH = DEFAULT_POLICY_PATH;
export const GENERATOR_PATH = ".agents/skills/create-verification-skill";
export const CLAUDE_SKILLS_PATH = ".claude/skills";
export const AGENTS_PATH = "AGENTS.md";
const WORKFLOW_PATH = ".github/workflows/aletha.yml";
const GITIGNORE_PATH = ".gitignore";
/** Where `.claude/skills` points: the folder every other harness reads by itself. */
const SKILLS_LINK_TARGET = "../.agents/skills";
/** The ESLint plugin the ratchet config imports: the npm package `eslint-plugin-aletha` (#652). */
export const PLUGIN = "eslint-plugin-aletha";
/** Stop-hook state, the ratchet's ESLint report and driver output: never committed. */
const CACHE_IGNORE = ".aletha/.cache/";
const CACHE_IGNORE_LINES = [CACHE_IGNORE, ".aletha/.cache", `/${CACHE_IGNORE}`, "/.aletha/.cache"];

/** How a planned path is written; a path that is kept has none. */
export type Write =
  /** A new file, created only when nothing is at the path. */
  | { readonly kind: "file"; readonly text: string }
  /** The new text of a regular file that is there. */
  | { readonly kind: "replace"; readonly text: string }
  | { readonly kind: "link"; readonly target: string }
  /** The generator skill's folder, copied from the template by `installGenerator`. */
  | { readonly kind: "generator" };

/** One path of the plan and what the run does with it. */
export type Action =
  | { readonly path: string; readonly change: "kept" }
  | { readonly path: string; readonly change: "created" | "updated"; readonly write: Write };

/** What `init` kept that the user has to complete by hand; each becomes a next step. */
export type Note = "agents-kept" | "claude-skills-kept";

/** The whole plan: nothing is written while `problems` holds a line. */
export interface InitPlan {
  readonly actions: readonly Action[];
  /** One `<path>: <problem and fix>` line each. */
  readonly problems: readonly string[];
  readonly notes: readonly Note[];
}

type Planned =
  { readonly action: Action; readonly note?: Note } | { readonly problems: readonly string[] };

const kept = (path: string): Planned => ({ action: { path, change: "kept" } });

const created = (path: string, text: string): Planned => ({
  action: { path, change: "created", write: { kind: "file", text } },
});

const replaced = (path: string, text: string): Planned => ({
  action: { path, change: "updated", write: { kind: "replace", text } },
});

const refused = (path: string, problems: readonly string[]): Planned => ({
  problems: problems.map((problem) => `${path}: ${problem}`),
});

/** The refusal for an entry that is neither absent nor a regular file, where a file is planned. */
function noFile(path: string, entry: Exclude<Entry, { kind: "absent" | "file" }>): Planned {
  if (entry.kind === "blocked") return refused(path, [entry.problem]);
  if (entry.kind === "folder") {
    return refused(path, ["is a folder where a file is needed: move it away"]);
  }
  return refused(path, [
    `is a symlink to ${onOneLine(entry.target)}: init reads and writes regular files only; put the file itself there`,
  ]);
}

/** The issue lines of a planner's or reader's refusal; any other error is thrown on. */
function issuesOf(error: unknown): readonly string[] {
  const refusal =
    error instanceof InitGateError ||
    error instanceof GateWorkflowError ||
    error instanceof PolicyError ||
    error instanceof GateConfigError;
  if (!refusal) throw error;
  return error.issues.map(onOneLine);
}

/** A file `init` writes only when it is absent. */
interface FileRule {
  readonly path: string;
  /** The planner's text; its refusal becomes the path's problems. */
  readonly content: () => string;
  /** Why the product would refuse the file that is there; none: it is kept as it is. */
  readonly refusals?: (text: string) => readonly string[];
}

function planFile(root: string, rule: FileRule): Planned {
  const { path } = rule;
  const entry = inspect(root, path);
  if (entry.kind === "file") {
    const problems = rule.refusals?.(entry.text) ?? [];
    return problems.length > 0 ? refused(path, problems) : kept(path);
  }
  if (entry.kind !== "absent") return noFile(path, entry);
  try {
    return created(path, rule.content());
  } catch (error) {
    return refused(path, issuesOf(error));
  }
}

/**
 * The refusals of an existing JSON file by the product's own reader `parse`, each with `fix`: a
 * repository whose policy or gate config the product refuses is not set up, so the run stops.
 */
function readerRefusals(text: string, parse: (value: unknown) => unknown, fix: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return [`is not JSON (${onOneLine(cause)}); ${fix}`];
  }
  try {
    parse(value);
    return [];
  } catch (error) {
    return issuesOf(error).map((issue) => `${issue}; ${fix}`);
  }
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function planPolicy(root: string, { repo, cli }: InitInputs): Planned {
  if (repo === null && inspect(root, POLICY_PATH).kind === "absent") {
    return refused(POLICY_PATH, [
      "the repository's name on GitHub is not known (the remote origin of this folder names none): pass --repo <owner>/<repo>",
    ]);
  }
  const fix = `correct the file (\`${cli} policy check\` names each key) or move it away, then run again`;
  return planFile(root, {
    path: POLICY_PATH,
    content: () => json(initialPolicy({ repo: repo ?? "" })),
    refusals: (text) => readerRefusals(text, parsePolicy, fix),
  });
}

/**
 * What `initialGateConfig` is given: each detected build tool's row, and on a root with
 * `package.json` the script rows and the ratchet. A tool whose lockfile has a rival gets no row:
 * which one stays is a next step (`rivalsStep`).
 */
function gateInput({ cli, javascript, detection }: InitInputs): InitialGateInput {
  const buildChecks = detection.buildTools.flatMap(({ check, rival }) => (rival ? [] : [check]));
  if (javascript === null) return { cli, typescript: false, buildChecks };
  const { scripts, eslint, typescript } = javascript;
  return { cli, scripts, eslint, typescript, buildChecks };
}

function planGateConfig(root: string, inputs: InitInputs): Planned {
  const fix = "correct the file or move it away, then run again";
  return planFile(root, {
    path: GATE_CONFIG_PATH,
    content: () => json(initialGateConfig(gateInput(inputs))),
    refusals: (text) => readerRefusals(text, parseGateConfig, fix),
  });
}

/** The ratchet's ESLint config, only for a root with `package.json`. */
function planRatchetConfig(root: string, { javascript }: InitInputs): Planned[] {
  if (javascript === null) return [];
  return [
    planFile(root, {
      path: RATCHET_ESLINT_CONFIG_PATH,
      content: () =>
        ratchetEslintConfig({
          presets: presetsForStack(javascript.stack),
          typescript: javascript.typescript,
          plugin: PLUGIN,
        }),
    }),
  ];
}

/**
 * The workflow only for a repository on GitHub Actions; any other gets it from `gate workflow`.
 * Its judge sets up the toolchains of the detected build tools from the root's names, as
 * `gate workflow --root` renders them; a tool whose lockfile has a rival gets none, as it gets no
 * gate row (the stale lockfile's install would fail the job before the gate). Without an install
 * (no `package.json`) the judge installs no npm dependencies.
 */
function planWorkflow(root: string, inputs: InitInputs): Planned[] {
  const { detection, cli, javascript, rootEntries } = inputs;
  if (detection.ci.value !== "github-actions") return [];
  const buildTools = detection.buildTools.flatMap(({ value, rival }) => (rival ? [] : [value]));
  const content = () =>
    renderGateWorkflow({ cli, install: javascript?.install, buildTools, rootEntries });
  return [planFile(root, { path: WORKFLOW_PATH, content })];
}

/**
 * Whether the planned gate has a row with an `edit` command: only on a root with `package.json`,
 * whose `ratchet` row has one. Without such a row an edit hook would start the CLI on every edit
 * to run nothing, so none is wired.
 */
function hasEditRows({ javascript }: InitInputs): boolean {
  return javascript !== null;
}

/** Whether `init` wires the edit hook of `harness`: one that has one, with edit rows to run. */
export function wiresEditHook(harness: StopHookHarness, inputs: InitInputs): boolean {
  return hasEditRows(inputs) && hasEditHook(harness);
}

/** A harness's hook file to plan: the CLI it calls, and whether the gate has edit rows. */
interface HookWiring {
  readonly harness: StopHookHarness;
  readonly cli: string;
  readonly editRows: boolean;
}

/**
 * The hook file of `harness` for the text that is there (`existing`, null for none): the stop hook
 * by `planStopHook`, and with edit rows for a harness with an edit hook (Claude Code, omp) the
 * edit hook by `planEditHook` on top, both in the one file. Without edit rows omp's module is
 * written without its edit handler.
 */
function planHooks(wiring: HookWiring, existing: string | null): StopHookPlan {
  const { harness, cli, editRows } = wiring;
  const stop = planStopHook({ harness, cli, existing, withEdit: editRows });
  if (!editRows || !hasEditHook(harness)) return stop;
  return planEditHook({ harness, cli, existing: stop.content });
}

/**
 * The hook file of `harness`: created, or merged by `planHooks` with the text that is there
 * (`updated` when that changes it, `kept` when not); a file it cannot merge is refused.
 */
function planHook(root: string, wiring: HookWiring): Planned {
  try {
    const fresh = planHooks(wiring, null);
    const entry = inspect(root, fresh.path);
    if (entry.kind === "absent") return created(fresh.path, fresh.content);
    if (entry.kind !== "file") return noFile(fresh.path, entry);
    const merged = planHooks(wiring, entry.text);
    return merged.content === entry.text
      ? kept(merged.path)
      : replaced(merged.path, merged.content);
  } catch (error) {
    if (!(error instanceof InitHookError)) throw error;
    return { problems: error.issues.map(onOneLine) };
  }
}

function planGenerator(root: string): Planned {
  const entry = inspect(root, GENERATOR_PATH);
  if (entry.kind === "absent") {
    return { action: { path: GENERATOR_PATH, change: "created", write: { kind: "generator" } } };
  }
  if (entry.kind === "folder") return kept(GENERATOR_PATH);
  if (entry.kind === "file") {
    return refused(GENERATOR_PATH, ["is a file where the skill's folder is needed: move it away"]);
  }
  return noFile(GENERATOR_PATH, entry);
}

/**
 * `.claude/skills`, the only place Claude Code reads project skills from: a link to
 * `.agents/skills`. A folder of the repository's own is kept and becomes a next step; a link to
 * anywhere else and a file are refused.
 */
function planClaudeSkills(root: string): Planned {
  const path = CLAUDE_SKILLS_PATH;
  const entry = inspect(root, path);
  const link: Write = { kind: "link", target: SKILLS_LINK_TARGET };
  if (entry.kind === "absent") return { action: { path, change: "created", write: link } };
  if (entry.kind === "folder")
    return { action: { path, change: "kept" }, note: "claude-skills-kept" };
  if (entry.kind === "file") {
    return refused(path, [
      `is a file where the link to ${SKILLS_LINK_TARGET} is needed: move it away`,
    ]);
  }
  if (entry.kind === "blocked") return refused(path, [entry.problem]);
  if (entry.target.replace(/\/+$/, "") === SKILLS_LINK_TARGET) return kept(path);
  return refused(path, [
    `is a symlink to ${onOneLine(entry.target)}, not to ${SKILLS_LINK_TARGET}: Claude Code would not see the skills init writes; point it there or remove it, then run again`,
  ]);
}

/**
 * `AGENTS.md` only for a repository without one; what is there, a link too, is never touched. A
 * file that already names the gate's command needs nothing; any other gets the text as a next step.
 */
function planAgents(root: string, inputs: InitInputs): Planned {
  const { cli } = inputs;
  const entry = inspect(root, AGENTS_PATH);
  if (entry.kind === "file" && entry.text.includes(`${cli} gate run`)) return kept(AGENTS_PATH);
  if (entry.kind === "file" || entry.kind === "link") {
    return { action: { path: AGENTS_PATH, change: "kept" }, note: "agents-kept" };
  }
  return planFile(root, {
    path: AGENTS_PATH,
    content: () => agentsMd(agentsTextInput(inputs)),
  });
}

/** The ignore line for `.aletha/.cache/`, appended unless a line of the file ignores it. */
function planGitignore(root: string): Planned {
  const entry = inspect(root, GITIGNORE_PATH);
  if (entry.kind === "absent") return created(GITIGNORE_PATH, `${CACHE_IGNORE}\n`);
  if (entry.kind !== "file") return noFile(GITIGNORE_PATH, entry);
  const lines = entry.text.split(/\r?\n/).map((line) => line.trim());
  if (lines.some((line) => CACHE_IGNORE_LINES.includes(line))) return kept(GITIGNORE_PATH);
  const separator = entry.text === "" || entry.text.endsWith("\n") ? "" : "\n";
  return replaced(GITIGNORE_PATH, `${entry.text}${separator}${CACHE_IGNORE}\n`);
}

/** The paths rendered from a template whose bytes the manifest records, beside the generator's. */
const TEMPLATED = new Set([
  POLICY_PATH,
  GATE_CONFIG_PATH,
  RATCHET_ESLINT_CONFIG_PATH,
  WORKFLOW_PATH,
  AGENTS_PATH,
]);

const actionsOf = (planned: readonly Planned[]): Action[] =>
  planned.flatMap((item) => ("action" in item ? [item.action] : []));

/** `.aletha/installed.json`, planned after every other path from what the run writes. */
function planManifest(root: string, inputs: InitInputs, actions: readonly Action[]): Planned {
  const entry = inspect(root, INSTALLED_PATH);
  if (entry.kind !== "absent" && entry.kind !== "file") return noFile(INSTALLED_PATH, entry);
  const existing = entry.kind === "file" ? entry.text : null;
  const manifest = manifestText({ existing, inputs, actions, templated: TEMPLATED });
  if ("problems" in manifest) return refused(INSTALLED_PATH, manifest.problems);
  if (existing === null) return created(INSTALLED_PATH, manifest.text);
  return manifest.text === existing
    ? kept(INSTALLED_PATH)
    : replaced(INSTALLED_PATH, manifest.text);
}

/**
 * Plans every path `init` handles below `root`, in the order of the report, and writes nothing.
 * It reads the entries the plan needs and follows no symlink. One refusal anywhere leaves the
 * whole plan unwritten: the caller prints `problems` and stops.
 */
export function planInit(root: string, inputs: InitInputs): InitPlan {
  const { harnesses, cli } = inputs;
  const editRows = hasEditRows(inputs);
  const planned: Planned[] = [
    planGenerator(root),
    ...(harnesses.includes("claude") ? [planClaudeSkills(root)] : []),
    ...harnesses.map((harness) => planHook(root, { harness, cli, editRows })),
    planPolicy(root, inputs),
    planGateConfig(root, inputs),
    planFile(root, { path: CORRECTIONS_PATH, content: () => "" }),
    ...planRatchetConfig(root, inputs),
    ...planWorkflow(root, inputs),
    planAgents(root, inputs),
    planGitignore(root),
  ];
  planned.push(planManifest(root, inputs, actionsOf(planned)));
  return {
    actions: actionsOf(planned),
    problems: planned.flatMap((item) => ("problems" in item ? item.problems : [])),
    notes: planned.flatMap((item) =>
      "action" in item && item.note !== undefined ? [item.note] : [],
    ),
  };
}
