import { closeSync, constants, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { InitHookError, fileState, onOneLine } from "@aletha/core";
import type { FileStateName, InstalledManifest } from "@aletha/core";
import { GENERATOR, TRACKED_SKILLS, skillPath, skillTemplate } from "../../verify-skill/index.ts";
import type { TrackedSkill } from "../../verify-skill/index.ts";
import { inspect } from "../setup/files.ts";
import type { Entry } from "../setup/files.ts";
import type { InitInputs } from "../setup/inputs.ts";
import { hashOf } from "../setup/installed.ts";
import { trackedSkillOf } from "../setup/plan.ts";
import { presentRuleTable } from "../setup/rule-table.ts";
import {
  AGENTS_PATH,
  agentsRendering,
  gateConfigRendering,
  hasEditRows,
  issuesOf,
  planHooks,
  policyRendering,
  pullRequestRendering,
  ratchetRendering,
  workflowRendering,
} from "../setup/render.ts";
import type { HookWiring, Rendering } from "../setup/render.ts";

/** Where one path stands against what this Aletha renders for it, and what `update` writes there. */
export interface PathState {
  readonly path: string;
  readonly state: FileStateName;
  /** True when `update --check` fails on the path. */
  readonly behind: boolean;
  /** What this Aletha writes at the path; null for an entry `init` keeps as the repository's own. */
  readonly rendered: string | Uint8Array | null;
  /** The text of the regular file at the path; null when there is none. */
  readonly present: string | null;
  /** Whether the manifest records the path: a file copied or rendered from a template, no hook file. */
  readonly recorded: boolean;
}

/** The states of a path `update` writes. */
const WRITTEN: readonly FileStateName[] = ["will be created", "will be replaced"];

/** A path's state, or the lines that refuse the run, each `<path>: <problem>` or the planner's. */
type Checked = PathState | { readonly problems: readonly string[] };

/** The regular file's bytes, opened without following a link put there since it was looked at. */
function readBytes(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Why an entry that is neither absent nor a regular file stops the run where a file is rendered. */
function entryProblem(path: string, entry: Exclude<Entry, { kind: "absent" | "file" }>): string {
  if (entry.kind === "blocked") return `${path}: ${entry.problem}`;
  return `${path}: is a ${entry.kind} where a file is needed: update compares regular files only; put the file itself there`;
}

/**
 * Whether `init` keeps the entry at `path`, which is neither absent nor a regular file, as the
 * repository's own: a link at `AGENTS.md`, and anything below a tracked skill's folder when
 * that is a real folder (`init` keeps it as a whole: a folder, a link, or a symlinked folder on
 * the way). A block at or above that folder, and every other such entry, `init` refuses.
 */
function keptByInit(root: string, path: string, entry: Entry): boolean {
  if (path === AGENTS_PATH) return entry.kind === "link";
  const skill = trackedSkillOf(path);
  return skill !== null && inspect(root, skill).kind === "folder";
}

/**
 * Whether the folder of the skill `name` is a skill of the repository's own that happens to have
 * the name: it is there, the manifest records no file of it and no file has the template's text. `init` keeps such a folder whole,
 * so `update` adds no file to it. Never the generator, which a repository set up before the
 * manifest has unrecorded.
 */
function ownSkill(root: string, name: TrackedSkill, manifest: InstalledManifest | null): boolean {
  const folder = skillPath(name);
  if (name === GENERATOR || inspect(root, folder).kind === "absent") return false;
  if (Object.keys(manifest?.files ?? {}).some((path) => path.startsWith(`${folder}/`)))
    return false;
  return !skillTemplate(name).some(({ path, bytes }) => {
    const entry = inspect(root, `${folder}/${path}`);
    return entry.kind === "file" && entry.text === bytes.toString("utf8");
  });
}

/**
 * The states of the files of the skill `name`. A skill whose folder is gone though the manifest
 * records a file of it was deleted by somebody, and stays deleted as a whole: a file its template
 * got since is no new one there, it would lie in the folder without its `SKILL.md`.
 */
function skillStates(
  root: string,
  name: TrackedSkill,
  manifest: InstalledManifest | null,
): Checked[] {
  const folder = skillPath(name);
  const states = skillTemplate(name).map(({ path, bytes }) =>
    templatedState(root, `${folder}/${path}`, bytes, manifest),
  );
  const deleted =
    inspect(root, folder).kind === "absent" &&
    states.some((item) => "state" in item && item.state === "deleted locally");
  if (!deleted) return states;
  return states.map((item) =>
    "state" in item ? { ...item, state: "deleted locally", behind: false } : item,
  );
}

/**
 * The state of a file rendered as `bytes`: `fileState` with the hashes and the path's record. An
 * entry `init` keeps (`keptByInit`) is `changed locally` and not behind, as `init` never writes
 * there; any other entry that is no regular file refuses the run, as `init` refuses it.
 */
function templatedState(
  root: string,
  path: string,
  bytes: string | Uint8Array,
  manifest: InstalledManifest | null,
): Checked {
  const entry = inspect(root, path);
  if (entry.kind !== "absent" && entry.kind !== "file") {
    if (keptByInit(root, path, entry)) {
      const own = {
        state: "changed locally",
        behind: false,
        rendered: null,
        present: null,
      } as const;
      return { path, ...own, recorded: true };
    }
    return { problems: [entryProblem(path, entry)] };
  }
  const present = entry.kind === "file" ? hashOf(readBytes(join(root, path))) : null;
  const recorded =
    manifest !== null && Object.hasOwn(manifest.files, path) ? manifest.files[path] : undefined;
  const state = fileState({ entry: recorded, present, rendered: hashOf(bytes) });
  const text = entry.kind === "file" ? entry.text : null;
  return { path, ...state, rendered: bytes, present: text, recorded: true };
}

/** The state of a rendering's path; the renderer's refusal refuses the run. */
function renderedState(
  root: string,
  { path, render }: Rendering,
  manifest: InstalledManifest | null,
): Checked {
  let text: string;
  try {
    text = render();
  } catch (error) {
    return { problems: issuesOf(error).map((issue) => `${path}: ${issue}`) };
  }
  return templatedState(root, path, text, manifest);
}

/**
 * A hook file as `init` merges it: `current` when the merge leaves the text, `will be replaced`
 * when it changes it, `will be created` when nothing is there; a file it cannot merge refuses.
 */
function hookState(root: string, wiring: HookWiring): Checked {
  try {
    const fresh = planHooks(wiring, null);
    const { path } = fresh;
    const hook = { path, rendered: fresh.content, present: null, recorded: false } as const;
    const entry = inspect(root, path);
    if (entry.kind === "absent") return { ...hook, state: "will be created", behind: true };
    if (entry.kind !== "file") return { problems: [entryProblem(path, entry)] };
    const merged = planHooks(wiring, entry.text);
    const there = { ...hook, rendered: merged.content, present: entry.text };
    return merged.content === entry.text
      ? { ...there, state: "current", behind: false }
      : { ...there, state: "will be replaced", behind: true };
  } catch (error) {
    if (!(error instanceof InitHookError)) throw error;
    return { problems: error.issues.map(onOneLine) };
  }
}

/**
 * Whether `AGENTS.md` holds the enforcement table after the run: it does already, or `update`
 * writes the file, which nobody changed since Aletha wrote it.
 */
function willHoldRuleTable(root: string, manifest: InstalledManifest | null): boolean {
  if (presentRuleTable(root) === true) return true;
  const state = templatedState(root, AGENTS_PATH, "", manifest);
  return "state" in state && WRITTEN.includes(state.state);
}

/**
 * Every path `init` writes from a template, in `init`'s report order, with its state; or the
 * lines that refuse the run. Reads the paths and writes nothing.
 */
export function pathStates(
  root: string,
  inputs: InitInputs,
  manifest: InstalledManifest | null,
): { readonly states: readonly PathState[] } | { readonly problems: readonly string[] } {
  const { harnesses, cli } = inputs;
  const editRows = hasEditRows(inputs);
  const gateConfig = renderedState(
    root,
    gateConfigRendering(inputs, willHoldRuleTable(root, manifest)),
    manifest,
  );
  const keepsGate = !("state" in gateConfig && WRITTEN.includes(gateConfig.state));
  const renderings = [
    ...ratchetRendering(inputs),
    ...workflowRendering(inputs),
    ...pullRequestRendering(root, inputs),
    agentsRendering(root, inputs, keepsGate),
  ];
  const checked: Checked[] = [
    ...TRACKED_SKILLS.filter((name) => !ownSkill(root, name, manifest)).flatMap((name) =>
      skillStates(root, name, manifest),
    ),
    ...harnesses.map((harness) => hookState(root, { harness, cli, editRows })),
    renderedState(root, policyRendering(inputs), manifest),
    gateConfig,
    ...renderings.map((rendering) => renderedState(root, rendering, manifest)),
  ];
  const problems = checked.flatMap((item) => ("problems" in item ? item.problems : []));
  if (problems.length > 0) return { problems };
  return { states: checked.flatMap((item) => ("problems" in item ? [] : [item])) };
}
