import {
  INSTALLED_PATH,
  lineDiff,
  parsePolicy,
  protectedFiles,
  renderInstalled,
} from "@aletha/core";
import type { InstalledEntry } from "@aletha/core";
// A JSON import, as in `program.ts`: the promoted bundle inlines it.
import packageJson from "../../../package.json" with { type: "json" };
import { TRACKED_SKILLS, installSkill, skillPath } from "../../verify-skill/index.ts";
import { createFile, inspect, replaceFile } from "../setup/files.ts";
import { hashOf } from "../setup/installed.ts";
import { trackedSkillOf } from "../setup/plan.ts";
import { POLICY_PATH } from "../setup/render.ts";
import { missingGroupLines, missingTableRowLines, unrecordedLines } from "./open-steps.ts";
import type { UpdatePlan, UpdateResult } from "./plan.ts";
import type { PathState } from "./states.ts";

/** A path `update` writes: one that is behind and nobody changed, or that is new. */
type Write = PathState & {
  readonly state: "will be replaced" | "will be created";
  readonly rendered: string | Uint8Array;
};

const isWrite = (item: PathState): item is Write =>
  item.rendered !== null && (item.state === "will be replaced" || item.state === "will be created");

/** The text of a rendering; a skill's template files are Markdown, so UTF-8 as read. */
const textOf = (bytes: string | Uint8Array): string =>
  typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);

/**
 * The manifest entry of `item` after the run, `earlier` being the one there: a written or current
 * file records its hash as written and rendered, so a repository set up before the manifest is
 * adopted; a changed file records the rendering it was shown as `rendered`, keeping its `written`
 * (without an entry, that rendering is `written` too: `fileState` then names the file changed
 * locally and not behind, until the template changes again); anything else keeps what it had.
 */
function entryAfter(
  item: PathState,
  earlier: InstalledEntry | undefined,
): InstalledEntry | undefined {
  if (!item.recorded || item.rendered === null || item.state === "deleted locally") return earlier;
  const hash = hashOf(item.rendered);
  if (item.state !== "changed locally") return { written: hash, rendered: hash };
  return { written: earlier?.written ?? hash, rendered: hash };
}

/** The text of `.aletha/installed.json` once every planned write is done, with the plan's inputs. */
function manifestAfter({ installed, inputs, states }: UpdatePlan): string {
  const files: Record<string, InstalledEntry> = { ...installed?.manifest.files };
  for (const item of states) {
    const earlier = Object.hasOwn(files, item.path) ? files[item.path] : undefined;
    const entry = entryAfter(item, earlier);
    if (entry !== undefined) files[item.path] = entry;
  }
  return renderInstalled({ version: 1, inputs, files });
}

/**
 * Per tracked skill whose folder is absent and whose every file is new, the file whose write copies
 * the whole skill with `installSkill`, as `init` does; the files of any other skill are written on
 * their own.
 */
function wholeSkills(root: string, states: readonly PathState[]): ReadonlyMap<string, string> {
  const whole = new Map<string, string>();
  for (const skill of TRACKED_SKILLS.map(skillPath)) {
    const files = states.filter(({ path }) => trackedSkillOf(path) === skill);
    const [first] = files;
    const allNew = files.every(({ state }) => state === "will be created");
    if (first !== undefined && allNew && inspect(root, skill).kind === "absent") {
      whole.set(skill, first.path);
    }
  }
  return whole;
}

/**
 * Why the entry at `path` is no longer what `update` read (`present`: the file's text, null for
 * nothing there), each folder on the way checked again from the root; null when it still is.
 */
function changedSinceRead(root: string, path: string, present: string | null): string | null {
  const entry = inspect(root, path);
  if (entry.kind === "blocked") return entry.problem;
  if (present === null) return entry.kind === "absent" ? null : `a ${entry.kind} appeared there`;
  if (entry.kind === "file" && entry.text === present) return null;
  return entry.kind === "file" ? "its text changed" : `it is a ${entry.kind} now`;
}

/**
 * Writes `item` once its path is still what was read: replaced without following a link, created
 * exclusively, so an entry put there in between is never overwritten or written through. Inside a
 * skill copied whole, only its file in `whole` writes. Returns the refusal, null when done; a file system
 * error throws.
 */
function write(root: string, item: Write, whole: ReadonlyMap<string, string>): string | null {
  const name = TRACKED_SKILLS.find((skill) => skillPath(skill) === trackedSkillOf(item.path));
  const first = name === undefined ? undefined : whole.get(skillPath(name));
  if (name !== undefined && first !== undefined) {
    if (item.path !== first) return null;
    const changed = changedSinceRead(root, skillPath(name), null);
    if (changed !== null) return changed;
    const result = installSkill(root, name);
    return result.ok ? null : result.refusal;
  }
  const changed = changedSinceRead(root, item.path, item.present);
  if (changed !== null) return changed;
  const text = textOf(item.rendered);
  if (item.state === "will be replaced") replaceFile(root, item.path, text);
  else createFile(root, item.path, text);
  return null;
}

/** The line that stops the run at `path`, from a refusal or a file system error. */
function attempt(path: string, run: () => string | null): string | null {
  let cause: string | null;
  try {
    cause = run();
  } catch (error) {
    cause = error instanceof Error ? error.message : String(error);
  }
  return cause === null
    ? null
    : `${path}: could not be written (${cause}): the path changed since update read it, or update may not write there`;
}

/** The lines of a path `update` does not write: its state, and for a changed file the diff. */
function keptLines(root: string, item: PathState): string[] {
  const { path, state, rendered, present } = item;
  if (state === "deleted locally") {
    const skill = trackedSkillOf(path);
    const keptSkill = skill !== null && inspect(root, skill).kind !== "absent";
    const how = keptSkill ? ` with the whole skill, once ${skill} is moved away` : "";
    return [`deleted locally: ${path}: aletha init creates it again${how}`];
  }
  const line = `${state}: ${path}`;
  if (state !== "changed locally" || rendered === null || present === null) return [line];
  const diff = lineDiff(present, textOf(rendered), {
    from: `${path} (this repository)`,
    to: `${path} (aletha ${packageJson.version})`,
  });
  return [line, ...diff.split("\n").slice(0, -1)];
}

/** The `protected:` line: the written paths the repository's policy protects, if any. */
function protectedLine(root: string, written: readonly string[]): string[] {
  const entry = inspect(root, POLICY_PATH);
  if (entry.kind !== "file") return [];
  const policy = parsePolicy(JSON.parse(entry.text));
  const hits = protectedFiles(written, policy.protectedPaths).map(({ file }) => file);
  if (hits.length === 0) return [];
  return [
    `protected: ${hits.join(", ")}: commit them on a branch; the pull request waits for a human merge`,
  ];
}

/** The last lines: the counts, and the commit of what was written. */
function closingLines(states: readonly PathState[], written: readonly string[]): string[] {
  const count = (state: PathState["state"]): string =>
    String(states.filter((item) => item.state === state).length);
  const files = written.filter((path) => path !== INSTALLED_PATH);
  return [
    `update: ${count("will be replaced")} replaced, ${count("will be created")} created, ${count("changed locally")} changed locally, ${count("deleted locally")} deleted locally`,
    ...(written.length === 0
      ? []
      : [
          `git add ${[...files, INSTALLED_PATH].join(" ")} && git commit -m "chore: update aletha files"`,
        ]),
  ];
}

/** What a run that stopped at `failure` prints, after the lines of what it did. */
function stopped(
  out: readonly string[],
  failure: string,
  done: number,
  total: number,
): UpdateResult {
  return {
    code: 1,
    out,
    err: [
      `update: ${failure}`,
      `update: stopped after ${String(done)} of ${String(total)} paths; the paths reported above stay as written and ${INSTALLED_PATH} was not written: run again after the fix`,
    ],
  };
}

/** The manifest after its new `text` is written: `kept` when it stays; or why the write failed. */
function writeManifest(
  { root, installed }: UpdatePlan,
  text: string,
): { readonly change: "kept" | "created" | "updated" } | { readonly failure: string } {
  if (installed?.text === text) return { change: "kept" };
  const failure = attempt(INSTALLED_PATH, () => {
    const changed = changedSinceRead(root, INSTALLED_PATH, installed?.text ?? null);
    if (changed !== null) return changed;
    if (installed === null) createFile(root, INSTALLED_PATH, text);
    else replaceFile(root, INSTALLED_PATH, text);
    return null;
  });
  if (failure !== null) return { failure };
  return { change: installed === null ? "created" : "updated" };
}

/**
 * `aletha update` without `--check`, on a plan without refusals: per path in the plan's order,
 * replaces what is behind and unchanged, creates what is new, and names the rest, a changed file
 * with the diff from it to the rendering. Then the manifest, rewritten last, so a run that stops
 * at a failed write leaves it as it was and the next run takes up where this one stopped.
 */
export function writeUpdate(plan: UpdatePlan): UpdateResult {
  const { root, states } = plan;
  const manifest = manifestAfter(plan);
  const total = states.filter(isWrite).length + (plan.installed?.text === manifest ? 0 : 1);
  const whole = wholeSkills(root, states);
  const out: string[] = [];
  const written: string[] = [];
  for (const item of states) {
    if (!isWrite(item)) {
      out.push(...keptLines(root, item));
      continue;
    }
    const failure = attempt(item.path, () => write(root, item, whole));
    if (failure !== null) return stopped(out, failure, written.length, total);
    out.push(`${item.state === "will be replaced" ? "replaced" : "created"}: ${item.path}`);
    written.push(item.path);
  }
  out.push(...plan.verifyLines);
  const result = writeManifest(plan, manifest);
  if ("failure" in result) return stopped(out, result.failure, written.length, total);
  if (result.change !== "kept") written.push(INSTALLED_PATH);
  out.push(`${result.change}: ${INSTALLED_PATH}`);
  out.push(...unrecordedLines(plan), ...missingGroupLines(plan), ...missingTableRowLines(plan));
  out.push(...protectedLine(root, written), ...closingLines(states, written));
  return { code: 0, out, err: [] };
}
