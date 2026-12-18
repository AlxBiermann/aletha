import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  chapterFileRefusal,
  evidenceBundlePath,
  fileRefusal,
  inEvidenceFolder,
  noRunRefusal,
  plannedArtifacts,
  printedArtifacts,
  upsertRun,
  videoChapters,
  videoChaptersPath,
} from "@aletha/core";
import type { ArtifactFileState, EvidenceArtifact, EvidenceRun } from "@aletha/core";
import { readTranscript, writeBundle } from "./bundle.ts";
import { EvidenceFailure, entryStat, isFileError, shownPath } from "./repo.ts";

// `aletha evidence artifacts <P-id>`: the file system half. The rules and refusal texts are
// `core/src/evidence-artifacts.ts`; this reads the transcript, the files and the chapter files,
// and writes the bundle only once every artifact passed.

/**
 * The two folders a ticket's artifacts are looked up in: the work tree, and the state root
 * (docs/architecture/local-mode.md), which is the work tree unless it is the local folder.
 */
export interface ArtifactRoots {
  readonly tree: string;
  readonly state: string;
  /** The local folder when it is the state root, so messages name its files (`shownPath`). */
  readonly shownIn?: string | undefined;
}

/** The folder that holds the stored `path`: the state root for `.aletha/…`, else the work tree. */
export function rootOf(roots: ArtifactRoots, path: string): string {
  return path.startsWith(".aletha/") ? roots.state : roots.tree;
}

/** What the file system says about the stored `path`, inside the folder `rootOf` names. */
export function fileState(roots: ArtifactRoots, path: string): ArtifactFileState {
  const root = rootOf(roots, path);
  const file = join(root, path);
  const stat = entryStat(file);
  if (stat === undefined) return { kind: "missing" };
  if (stat.isSymbolicLink()) return { kind: "symlink" };
  if (!stat.isFile()) return { kind: "other" };
  const inside = relative(realpathSync(root), realpathSync(file));
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    return { kind: "outside" };
  }
  if (inEvidenceFolder(inside.split(sep).join("/"))) return { kind: "evidence" };
  return { kind: "file", bytes: stat.size };
}

/** The text of `file`, or null when it cannot be read as a file. */
export function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (isFileError(error)) return null;
    throw error;
  }
}

/** The report line of `artifact` of run `id`, or an `EvidenceFailure` with its refusal. */
function checkedLine(roots: ArtifactRoots, id: string, artifact: EvidenceArtifact): string {
  const refusal = fileRefusal(id, artifact, fileState(roots, artifact.path));
  if (refusal !== null) throw new EvidenceFailure(refusal);
  const line = `artifact: ${id} ${artifact.kind} ${artifact.path}`;
  if (artifact.kind !== "video") return line;
  const file = videoChaptersPath(artifact.path);
  const fileProblem = chapterFileRefusal(id, artifact.path, fileState(roots, file));
  if (fileProblem !== null) throw new EvidenceFailure(fileProblem);
  const chapters = videoChapters(id, artifact.path, readText(join(rootOf(roots, file), file)));
  if ("refusal" in chapters) throw new EvidenceFailure(chapters.refusal);
  return `${line} (${String(chapters.chapters)} chapter${chapters.chapters === 1 ? "" : "s"})`;
}

/**
 * Records the files that the transcript of run `id` names in `artifact:` lines as its
 * `artifacts[]`, replacing an earlier list, and returns one report line per entry. `runs` is the
 * validated bundle of `issue` under the state root of `roots`, where a path under `.aletha/` is
 * looked up too; any other path is the work tree's. Any refusal throws an `EvidenceFailure`
 * before anything is written.
 */
export function registerArtifacts(
  roots: ArtifactRoots,
  issue: number,
  id: string,
  runs: readonly EvidenceRun[],
): string[] {
  const run = runs.find((r) => r.id === id);
  if (run === undefined) {
    const bundle = shownPath(evidenceBundlePath(issue), roots.shownIn);
    throw new EvidenceFailure(noRunRefusal(id, bundle));
  }
  const transcript = readTranscript(roots.state, run.transcript) ?? "";
  const printed = printedArtifacts(transcript, stripVTControlCharacters);
  const shownTranscript = shownPath(run.transcript, roots.shownIn);
  const planned = plannedArtifacts(id, shownTranscript, printed, runs);
  if ("refusal" in planned) throw new EvidenceFailure(planned.refusal);
  const lines = planned.artifacts.map((a) => checkedLine(roots, id, a));
  writeBundle(roots.state, issue, upsertRun(runs, { ...run, artifacts: planned.artifacts }));
  return lines;
}
