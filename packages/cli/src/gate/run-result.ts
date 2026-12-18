import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildGateResult } from "@aletha/core";
import type { CheckOutcome, GateCheck } from "@aletha/core";
import { GateRefusal } from "./run-config.ts";
import { probePath } from "./run-edited.ts";
import { failLines } from "./run-report.ts";
import type { TimedResult } from "./run-report.ts";

/** Where `--results` writes: the file as given, for messages, and its absolute path. */
export interface ResultsSink {
  readonly file: string;
  readonly path: string;
}

function codeOf(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : String(error);
}

function statTarget(path: string) {
  return statSync(path, { bigint: true, throwIfNoEntry: false });
}

/**
 * True when both paths name one existing file: the same device and inode, whatever the spelling
 * (another case on a case-insensitive file system, a link, `./`).
 */
function sameFile(first: string, second: string): boolean {
  const one = probePath(first, statTarget);
  if (one === undefined) return false;
  const other = probePath(second, statTarget);
  if (other === undefined) return false;
  return one.dev === other.dev && one.ino === other.ino;
}

/**
 * Prepares the results file of a run: `file` resolved against `judge` (the caller's working
 * directory, never the judged tree), with an existing file removed, so a run that is refused
 * later leaves no file, also not an older one. Refuses an empty name, the gate config itself
 * (`configPath` under any spelling, which the removal would delete), a file that cannot be
 * removed (a directory), and a directory that does not exist. `undefined` without `--results`.
 * Safe to call twice.
 */
export function openResults(
  file: string | undefined,
  judge: string,
  configPath: string,
): ResultsSink | undefined {
  if (file === undefined) return undefined;
  if (file === "") throw new GateRefusal("gate: --results needs a file");
  const path = resolve(judge, file);
  if (sameFile(path, resolve(judge, configPath))) {
    throw new GateRefusal(`gate: --results ${file}: is the gate config; name another file`);
  }
  try {
    rmSync(path, { force: true });
  } catch (error) {
    throw new GateRefusal(`gate: --results ${file}: cannot be replaced (${codeOf(error)})`);
  }
  if (statSync(dirname(path), { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new GateRefusal(`gate: --results ${file}: its directory does not exist`);
  }
  return { file, path };
}

/**
 * Variables that point git at a repository other than the one around its working directory. The
 * judged commit is read without them: a gate started by a git hook or under `--root` must name
 * the commit of the tree it judged, not of the repository its caller sits in.
 */
const GIT_REPOSITORY_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
];

/**
 * The commit a run with a results file judges, read before its first fix or check so that nothing
 * the run starts can move it: `HEAD` of the git work tree whose top level is `tree`. `null`
 * without a `sink` (no `--results`: git is not asked), and when `tree` is no work tree, has no
 * commit, or lies below a work tree's top level: the commit of a repository around the judged
 * directory is not the commit of what was judged. Uncommitted changes in `tree` are not seen:
 * whoever publishes the file for a commit judges a clean checkout of it.
 */
export function judgedHead(
  sink: ResultsSink | undefined,
  tree: string,
  env: NodeJS.ProcessEnv,
): string | null {
  if (sink === undefined) return null;
  const plain = Object.fromEntries(
    Object.entries(env).filter(([key]) => !GIT_REPOSITORY_VARIABLES.includes(key)),
  );
  const result = spawnSync("git", ["rev-parse", "--show-prefix", "HEAD^{commit}"], {
    cwd: tree,
    env: plain,
    encoding: "utf8",
  });
  if (result.status !== 0) return null;
  // Two lines: the path below the top level (empty at the top level), then the commit.
  const [prefix, head = ""] = result.stdout.split("\n");
  return prefix === "" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(head) ? head : null;
}

/** A check's result as the results file's outcome: seconds to the millisecond, a red check's report lines. */
function outcomeOf(result: TimedResult): CheckOutcome {
  const { id } = result;
  const seconds = Math.round(result.seconds * 1000) / 1000;
  if (result.status === "pass") return { id, status: "pass", seconds };
  if (result.status === "skip") return { id, status: "skip", seconds, reason: result.reason };
  return { id, status: "fail", seconds, lines: failLines(result) };
}

/** What a run judged and with what. */
interface Judged {
  /** The judged commit (`judgedHead`). */
  readonly head: string | null;
  /** The config as given (`--config`) and the sha256 of the bytes that were parsed. */
  readonly config: { readonly path: string; readonly sha256: string };
  /** Every check of the config, selected or not. */
  readonly checks: readonly GateCheck[];
}

/**
 * Writes the results file of a finished run, green or red, and nothing without a `sink`:
 * `buildGateResult` (core) as JSON with two spaces and a final newline. Atomic: written to a
 * new temporary file beside it and renamed, so a reader sees no file or the whole one, and a file
 * or link a check left at the name is replaced, never written through. A file that cannot be
 * written is a `GateRefusal`: a run asked for its result must not end as if it had one.
 */
export function writeResults(
  sink: ResultsSink | undefined,
  judged: Judged,
  results: readonly TimedResult[],
): void {
  if (sink === undefined) return;
  const result = buildGateResult({ ...judged, outcomes: results.map(outcomeOf) });
  const temporary = `${sink.path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    // `wx`: a new file, never through a file or link someone placed at the temporary name.
    writeFileSync(temporary, `${JSON.stringify(result, null, 2)}\n`, { flag: "wx" });
    renameSync(temporary, sink.path);
  } catch (error) {
    // Not when the name was taken: that file is someone else's.
    if (codeOf(error) !== "EEXIST") rmSync(temporary, { force: true });
    throw new GateRefusal(`gate: --results ${sink.file}: cannot be written (${codeOf(error)})`);
  }
}
