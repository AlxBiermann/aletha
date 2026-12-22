import {
  CORRECTIONS_PATH,
  ELECTRON_BOUNDARIES_PATH,
  GATE_CONFIG_PATH,
  INSTALLED_PATH,
  InitHookError,
  LINT_CONFIG_PATHS,
  RATCHET_ESLINT_CONFIG_PATH,
  onOneLine,
  parseGateConfig,
  parsePolicy,
} from "@aletha/core";
import { GENERATOR, TRACKED_SKILLS, skillPath } from "../../verify-skill/index.ts";
import type { TemplateSkill } from "../../verify-skill/index.ts";
import { inspect } from "./files.ts";
import type { Entry } from "./files.ts";
import type { InitInputs } from "./inputs.ts";
import { manifestText } from "./installed.ts";
import {
  AGENTS_PATH,
  POLICY_PATH,
  PR_TEMPLATE_PATH,
  REPO_UNKNOWN,
  WORKFLOW_PATH,
  agentsRendering,
  gateConfigRendering,
  hasEditRows,
  issuesOf,
  planHooks,
  ownPullRequestTemplate,
  policyRendering,
  pullRequestRendering,
  ratchetRendering,
  workflowRendering,
} from "./render.ts";
import type { HookWiring, Rendering } from "./render.ts";
import { presentRuleTable } from "./rule-table.ts";

export const GENERATOR_PATH = skillPath(GENERATOR);
export const CLAUDE_SKILLS_PATH = ".claude/skills";
const SKILL_PATHS: readonly string[] = TRACKED_SKILLS.map(skillPath);

/** The folder of the tracked skill that `path` is a file of; null for any other path. */
export function trackedSkillOf(path: string): string | null {
  return SKILL_PATHS.find((folder) => path.startsWith(`${folder}/`)) ?? null;
}
const GITIGNORE_PATH = ".gitignore";
/** Where `.claude/skills` points: the folder every other harness reads by itself. */
const SKILLS_LINK_TARGET = "../.agents/skills";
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
  /** A whole folder copied from a bundled template. */
  | { readonly kind: "skill"; readonly name: TemplateSkill };

/** One path of the plan and what the run does with it. */
export type Action =
  | { readonly path: string; readonly change: "kept" }
  | { readonly path: string; readonly change: "created" | "updated"; readonly write: Write };

/** What `init` kept that the user has to complete by hand; each becomes a next step. */
export type Note = "agents-kept" | "claude-skills-kept" | "pr-template-kept";

/** The whole plan: nothing is written while `problems` holds a line. */
export interface InitPlan {
  readonly actions: readonly Action[];
  /** One `<path>: <problem and fix>` line each. */
  readonly problems: readonly string[];
  readonly notes: readonly Note[];
}

export type Planned =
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

/** A file `init` writes only when it is absent: its rendering, whose refusal becomes the path's problems. */
interface FileRule extends Rendering {
  /** Why the product would refuse the file that is there; none: it is kept as it is. */
  readonly refusals?: (text: string) => readonly string[];
}

export function planFile(root: string, rule: FileRule): Planned {
  const { path } = rule;
  const entry = inspect(root, path);
  if (entry.kind === "file") {
    const problems = rule.refusals?.(entry.text) ?? [];
    return problems.length > 0 ? refused(path, problems) : kept(path);
  }
  if (entry.kind !== "absent") return noFile(path, entry);
  try {
    return created(path, rule.render());
  } catch (error) {
    return refused(path, issuesOf(error));
  }
}

/**
 * The refusals of an existing JSON file by the product's own reader `parse`, each with `fix`: a
 * repository whose policy or gate config the product refuses is not set up, so the run stops.
 */
export function readerRefusals(
  text: string,
  parse: (value: unknown) => unknown,
  fix: string,
): string[] {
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

function planPolicy(root: string, inputs: InitInputs): Planned {
  const { repo, cli } = inputs;
  if (repo === null && inspect(root, POLICY_PATH).kind === "absent") {
    return refused(POLICY_PATH, [REPO_UNKNOWN]);
  }
  const fix = `correct the file (\`${cli} policy check\` names each key) or move it away, then run again`;
  return planFile(root, {
    ...policyRendering(inputs),
    refusals: (text) => readerRefusals(text, parsePolicy, fix),
  });
}

/**
 * The lines `init` refuses `.aletha/policy.json` with for `inputs`, each `<path>: <problem>`; none
 * when it would write or keep it. `aletha update` asks this before it reads a kept policy.
 */
export function policyProblems(root: string, inputs: InitInputs): readonly string[] {
  const planned = planPolicy(root, inputs);
  return "problems" in planned ? planned.problems : [];
}

function planGateConfig(root: string, inputs: InitInputs): Planned {
  const fix = "correct the file or move it away, then run again";
  return planFile(root, {
    ...gateConfigRendering(
      inputs,
      presentRuleTable(root) ?? inspect(root, AGENTS_PATH).kind === "absent",
    ),
    refusals: (text) => readerRefusals(text, parseGateConfig, fix),
  });
}

/** The lines `init` refuses the gate config with, as `policyProblems` gives the policy's. */
export function gateConfigProblems(root: string, inputs: InitInputs): readonly string[] {
  const planned = planGateConfig(root, inputs);
  return "problems" in planned ? planned.problems : [];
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

export function planSkill(root: string, name: TemplateSkill): Planned {
  const path = skillPath(name);
  const entry = inspect(root, path);
  if (entry.kind === "absent") {
    return { action: { path, change: "created", write: { kind: "skill", name } } };
  }
  if (entry.kind === "folder") return kept(path);
  if (entry.kind === "file") {
    return refused(path, ["is a file where the skill's folder is needed: move it away"]);
  }
  return noFile(path, entry);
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
  return planFile(root, agentsRendering(root, inputs, true));
}

/**
 * The pull-request template only for a repository without one in any place GitHub reads. One that
 * is there stays as it is; when it does not name the proofs, that becomes a next step.
 */
function planPullRequestTemplate(root: string, inputs: InitInputs): Planned[] {
  const own = ownPullRequestTemplate(root);
  if (own === null) return pullRequestRendering(root, inputs).map((file) => planFile(root, file));
  const entry = inspect(root, own);
  if (entry.kind === "file" && entry.text.includes("evidence summary")) return [kept(own)];
  return [{ action: { path: own, change: "kept" }, note: "pr-template-kept" }];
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

/** The paths rendered from a template whose bytes the manifest records, beside the skills'. */
const TEMPLATED = new Set([
  POLICY_PATH,
  GATE_CONFIG_PATH,
  RATCHET_ESLINT_CONFIG_PATH,
  ...LINT_CONFIG_PATHS,
  ELECTRON_BOUNDARIES_PATH,
  WORKFLOW_PATH,
  PR_TEMPLATE_PATH,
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
    ...TRACKED_SKILLS.map((name) => planSkill(root, name)),
    ...(harnesses.includes("claude") ? [planClaudeSkills(root)] : []),
    ...harnesses.map((harness) => planHook(root, { harness, cli, editRows })),
    planPolicy(root, inputs),
    planGateConfig(root, inputs),
    planFile(root, { path: CORRECTIONS_PATH, render: () => "" }),
    ...ratchetRendering(inputs).map((rendering) => planFile(root, rendering)),
    ...workflowRendering(inputs).map((rendering) => planFile(root, rendering)),
    ...planPullRequestTemplate(root, inputs),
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
