import { createHash } from "node:crypto";
import { closeSync, constants, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { InitHookError, fileState, onOneLine } from "@aletha/core";
import type { FileStateName, InstalledManifest } from "@aletha/core";
import { generatorTemplate } from "../../verify-skill/index.ts";
import { inspect } from "../setup/files.ts";
import type { Entry } from "../setup/files.ts";
import type { InitInputs } from "../setup/inputs.ts";
import { GENERATOR_PATH } from "../setup/plan.ts";
import {
  agentsRendering,
  gateConfigRendering,
  hasEditRows,
  issuesOf,
  planHooks,
  policyRendering,
  ratchetRendering,
  workflowRendering,
} from "../setup/render.ts";
import type { HookWiring, Rendering } from "../setup/render.ts";

/** Where one path stands against what this Aletha renders for it. */
export interface PathState {
  readonly path: string;
  readonly state: FileStateName;
  /** True when `update --check` fails on the path. */
  readonly behind: boolean;
}

/** A path's state, or the lines that refuse the run, each `<path>: <problem>` or the planner's. */
type Checked = PathState | { readonly problems: readonly string[] };

/** `sha256:` and the hex SHA-256 of `bytes` (a string as UTF-8), as the manifest holds a hash. */
function hashOf(bytes: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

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

/** The hash of the regular file at `path`, null when nothing is there, or why it is no such file. */
function presentHash(root: string, path: string): string | null | { readonly problem: string } {
  const entry = inspect(root, path);
  if (entry.kind === "absent") return null;
  if (entry.kind === "file") return hashOf(readBytes(join(root, path)));
  return { problem: entryProblem(path, entry) };
}

/** The state of a file rendered as `bytes`: `fileState` with the hashes and the path's record. */
function templatedState(
  root: string,
  path: string,
  bytes: string | Uint8Array,
  manifest: InstalledManifest | null,
): Checked {
  const present = presentHash(root, path);
  if (present !== null && typeof present === "object") {
    return { problems: [present.problem] };
  }
  const entry =
    manifest !== null && Object.hasOwn(manifest.files, path) ? manifest.files[path] : undefined;
  return { path, ...fileState({ entry, present, rendered: hashOf(bytes) }) };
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
    const { path } = planHooks(wiring, null);
    const entry = inspect(root, path);
    if (entry.kind === "absent") return { path, state: "will be created", behind: true };
    if (entry.kind !== "file") return { problems: [entryProblem(path, entry)] };
    const merged = planHooks(wiring, entry.text);
    return merged.content === entry.text
      ? { path, state: "current", behind: false }
      : { path, state: "will be replaced", behind: true };
  } catch (error) {
    if (!(error instanceof InitHookError)) throw error;
    return { problems: error.issues.map(onOneLine) };
  }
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
  const renderings = [
    policyRendering(inputs),
    gateConfigRendering(inputs),
    ...ratchetRendering(inputs),
    ...workflowRendering(inputs),
    agentsRendering(inputs),
  ];
  const checked: Checked[] = [
    ...generatorTemplate().map(({ path, bytes }) =>
      templatedState(root, `${GENERATOR_PATH}/${path}`, bytes, manifest),
    ),
    ...harnesses.map((harness) => hookState(root, { harness, cli, editRows })),
    ...renderings.map((rendering) => renderedState(root, rendering, manifest)),
  ];
  const problems = checked.flatMap((item) => ("problems" in item ? item.problems : []));
  if (problems.length > 0) return { problems };
  return { states: checked.flatMap((item) => ("problems" in item ? [] : [item])) };
}
