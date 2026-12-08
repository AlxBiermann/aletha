import { EVIDENCE_ROOT } from "./evidence.ts";
import type { ControlStripper, EvidenceRun } from "./evidence.ts";
import { VIDEO_CHAPTERS_SUFFIX, VideoChaptersError, parseVideoChapters } from "./video-chapters.ts";
import type { VideoChapters } from "./video-chapters.ts";

// `aletha evidence artifacts <P-id>` (V-5): the media a proof printed become its run's
// `artifacts[]`. The rules that need no file system live here: which transcript lines count, how
// a printed path is normalised and checked, and every refusal text (`<cause>; <fix>`, one line).
// The command reads the transcript, the files and the chapter files (`cli/src/evidence`).

/** One entry of a run's `artifacts[]`. */
export type EvidenceArtifact = NonNullable<EvidenceRun["artifacts"]>[number];
export type ArtifactKind = EvidenceArtifact["kind"];

/** The largest file a run may register: 25 MiB (a 7-second drive video is about 100 KB). */
export const ARTIFACT_MAX_BYTES = 25 * 1024 * 1024;

/** The file extension each kind needs: what `aletha drive web` writes. */
export const ARTIFACT_EXTENSIONS: Readonly<Record<ArtifactKind, string>> = {
  screenshot: ".png",
  video: ".webm",
  trace: ".zip",
};

/** A line `aletha drive web` prints for a file it wrote; the path neither starts nor ends blank. */
const ARTIFACT_LINE = /^artifact: (screenshot|video|trace) (\S(?:.*\S)?)$/;
/** The stem of a name `aletha drive web` numbered itself because no `--name` was given. */
const AUTO_NUMBERED = /^(?:screenshot|video|trace)-\d+$/;
const DRIVE_NAME_HINT =
  "give it a fixed name with --name (aletha drive web screenshot|video start|trace start --name <name>)";

/**
 * The artifacts `transcript` names, in transcript order: every line that is exactly
 * `artifact: screenshot|video|trace <path>` once control sequences and a trailing `\r` are
 * stripped. Repeats stay; `plannedArtifacts` keeps the first line of each normalised path.
 */
export function printedArtifacts(transcript: string, strip: ControlStripper): EvidenceArtifact[] {
  const artifacts: EvidenceArtifact[] = [];
  for (const raw of transcript.split("\n")) {
    const [, kind, path] = ARTIFACT_LINE.exec(strip(raw).replace(/\r$/, "")) ?? [];
    if (path !== undefined) artifacts.push({ kind: kind as ArtifactKind, path });
  }
  return artifacts;
}

/** Whether `kept`, the segments of `path` other than empty and `.`, make no repo-relative POSIX path. */
function notPosix(path: string, kept: readonly string[]): boolean {
  if (path.includes("\\") || kept.length === 0) return true;
  if (kept.some((s) => s.trim() === "")) return true;
  return Array.from(path).some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);
}

/** The folder no artifact may lie in, and why: shared by the printed path and its real path. */
export const EVIDENCE_FOLDER = `the evidence folder ${EVIDENCE_ROOT}, which holds only the record and its transcripts`;
/** The next step for an artifact in `EVIDENCE_ROOT`. */
export const EVIDENCE_FOLDER_FIX =
  "let the proof write the file under .aletha/.cache/drive/ (the aletha drive web default) or another folder";

/**
 * Whether `path`, repo-relative with `/` separators, lies in `EVIDENCE_ROOT`; compared in lowercase,
 * since the file system may ignore case.
 */
export function inEvidenceFolder(path: string): boolean {
  return `${path}/`.toLowerCase().startsWith(EVIDENCE_ROOT);
}

/**
 * Why a printed path cannot be stored, or the path normalised: repo-relative POSIX, without empty
 * or `.` segments (`./a//b.png` → `a/b.png`), and outside `EVIDENCE_ROOT` in any case, which
 * holds only the record and its transcripts.
 */
function normalizedPath(id: string, path: string): { path: string } | { refusal: string } {
  const where = `${id} prints ${path}`;
  if (/^(?:\/|~|[A-Za-z]:)/.test(path)) {
    return {
      refusal: `${where}, an absolute path (a proof inside a with-copy.mjs temp copy prints paths outside this repository); run the proof at the repository root so it writes and prints repo-relative paths`,
    };
  }
  const segments = path.split("/");
  if (segments.includes("..")) {
    return {
      refusal: `${where}, a path with a .. segment; write the file inside the repository (aletha drive web writes to .aletha/.cache/drive/<session>/ by default)`,
    };
  }
  const kept = segments.filter((s) => s !== "" && s !== ".");
  if (notPosix(path, kept)) {
    return {
      refusal: `${where}, not a repo-relative POSIX path (backslash, control character or blank segment); print the path with / separators relative to the repository root`,
    };
  }
  const normalized = kept.join("/");
  if (inEvidenceFolder(normalized)) {
    return { refusal: `${where}, inside ${EVIDENCE_FOLDER}; ${EVIDENCE_FOLDER_FIX}` };
  }
  return { path: normalized };
}

/** Why the normalised `artifact` cannot be registered by run `id` by its name alone, or null. */
function nameRefusal(id: string, { kind, path }: EvidenceArtifact): string | null {
  const extension = ARTIFACT_EXTENSIONS[kind];
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (!name.endsWith(extension) || name.length === extension.length) {
    return `${id} prints ${kind} ${path}, which does not end in ${extension}; a screenshot is a .png, a video a .webm, a trace a .zip: print the file aletha drive web wrote`;
  }
  if (AUTO_NUMBERED.test(name.slice(0, -extension.length))) {
    return `${id} prints ${kind} ${path}, an auto-numbered name whose number depends on what earlier drives left, so a clean CI re-run may write another name; ${DRIVE_NAME_HINT}`;
  }
  return null;
}

/** The run other than `id` that registered `path`, or undefined. */
function registeredBy(runs: readonly EvidenceRun[], id: string, path: string): string | undefined {
  return runs.find((r) => r.id !== id && (r.artifacts ?? []).some((a) => a.path === path))?.id;
}

/**
 * The artifacts run `id` registers from `printed` (`printedArtifacts` of its transcript), or the
 * first refusal that needs no file system: none printed, a path that is absolute, has a `..`
 * segment, is no POSIX path or lies in the evidence folder, a wrong extension, an auto-numbered
 * name, a path another of `runs` registered. Paths come back normalised; one printed twice after
 * normalising counts once.
 */
export function plannedArtifacts(
  id: string,
  transcript: string,
  printed: readonly EvidenceArtifact[],
  runs: readonly EvidenceRun[],
): { artifacts: EvidenceArtifact[] } | { refusal: string } {
  if (printed.length === 0) {
    return {
      refusal: `${id}'s transcript ${transcript} names no artifact (no line "artifact: screenshot|video|trace <path>"); capture a proof that prints them, as aletha drive web does, then register again`,
    };
  }
  const artifacts: EvidenceArtifact[] = [];
  for (const entry of printed) {
    const normalized = normalizedPath(id, entry.path);
    if ("refusal" in normalized) return normalized;
    if (artifacts.some((a) => a.path === normalized.path)) continue;
    const artifact = { kind: entry.kind, path: normalized.path };
    const refusal = nameRefusal(id, artifact);
    if (refusal !== null) return { refusal };
    const owner = registeredBy(runs, id, artifact.path);
    if (owner !== undefined) {
      return {
        refusal: `${id} prints ${artifact.path}, which ${owner} already registered; each run registers its own files: let this proof write the file under another --name`,
      };
    }
    artifacts.push(artifact);
  }
  return { artifacts };
}

/** The refusal for run `id` without a run of that id in the bundle at `bundle`. */
export function noRunRefusal(id: string, bundle: string): string {
  return `no run ${id} in ${bundle}; capture it first (node tools/evidence.mjs run ${id} "<claim>" -- <command>, or aletha evidence run), then register its artifacts`;
}

/**
 * What the file system says about an artifact's path, as the command found it: `evidence` is a
 * regular file whose real path lies in `EVIDENCE_ROOT` (reached through a symlinked directory).
 */
export type ArtifactFileState =
  | { kind: "missing" }
  | { kind: "symlink" }
  | { kind: "other" }
  | { kind: "outside" }
  | { kind: "evidence" }
  | { kind: "file"; bytes: number };

const MIB = 1024 * 1024;

/** The refusal for `artifact` of run `id` given its file `state`, or null when it may be registered. */
export function fileRefusal(
  id: string,
  { kind, path }: EvidenceArtifact,
  state: ArtifactFileState,
): string | null {
  const where = `${id} prints ${kind} ${path}`;
  switch (state.kind) {
    case "missing":
      return `${where}, which does not exist; run the proof again so it writes the file, then register`;
    case "symlink":
      return `${where}, a symbolic link; let the proof write the file itself at that path`;
    case "other":
      return `${where}, which is not a regular file; print the file the proof wrote, not its directory`;
    case "outside":
      return `${where}, which resolves outside the repository through a symbolic link; write the file inside the repository, not behind a linked directory`;
    case "evidence":
      return `${where}, which resolves through a symbolic link inside ${EVIDENCE_FOLDER}; ${EVIDENCE_FOLDER_FIX}`;
    case "file":
      if (state.bytes <= ARTIFACT_MAX_BYTES) return null;
      return `${where}, ${(state.bytes / MIB).toFixed(1)} MiB, over the limit of ${String(ARTIFACT_MAX_BYTES / MIB)} MiB per file; record a shorter video or a smaller page`;
  }
}

/** The chapter file of a video beside it: `walk.webm` → `walk.chapters.json`. */
export function videoChaptersPath(videoPath: string): string {
  return `${videoPath.slice(0, -ARTIFACT_EXTENSIONS.video.length)}${VIDEO_CHAPTERS_SUFFIX}`;
}

const CHAPTERS_FIX =
  "record the video with aletha drive web video start|stop, which writes the chapter file beside it";

/**
 * The refusal for the chapter file of the video at `videoPath` of run `id` given its file
 * `state`, or null when it may be read: it must be a regular file inside the repository, at most
 * `ARTIFACT_MAX_BYTES`, like the artifacts themselves.
 */
export function chapterFileRefusal(
  id: string,
  videoPath: string,
  state: ArtifactFileState,
): string | null {
  const where = `${id} prints video ${videoPath}`;
  const file = videoChaptersPath(videoPath);
  switch (state.kind) {
    case "missing":
      return `${where} without its chapter file ${file}; ${CHAPTERS_FIX}`;
    case "symlink":
      return `${where}, but its chapter file ${file} is a symbolic link; ${CHAPTERS_FIX}`;
    case "other":
      return `${where}, but its chapter file ${file} is not a regular file; ${CHAPTERS_FIX}`;
    case "outside":
      return `${where}, but its chapter file ${file} resolves outside the repository through a symbolic link; ${CHAPTERS_FIX}`;
    case "evidence":
      return `${where}, but its chapter file ${file} resolves through a symbolic link inside ${EVIDENCE_FOLDER}; ${CHAPTERS_FIX}`;
    case "file":
      if (state.bytes <= ARTIFACT_MAX_BYTES) return null;
      return `${where}, but its chapter file ${file} is ${(state.bytes / MIB).toFixed(1)} MiB, over the limit of ${String(ARTIFACT_MAX_BYTES / MIB)} MiB; ${CHAPTERS_FIX}`;
  }
}

/**
 * `text` parsed as a chapter file; throws a `VideoChaptersError` with one line per problem. Also
 * read by `aletha evidence page` (`evidence-page.ts`), which checks the file again at build time.
 */
export function parseChapterText(text: string): VideoChapters {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    throw new VideoChaptersError([
      `invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    ]);
  }
  return parseVideoChapters(input);
}

/**
 * The number of chapters of the video at `videoPath` registered by run `id`, from the `text` of
 * its chapter file (null when missing), or the refusal: missing, invalid, or naming another video.
 */
export function videoChapters(
  id: string,
  videoPath: string,
  text: string | null,
): { chapters: number } | { refusal: string } {
  const file = videoChaptersPath(videoPath);
  const fix = CHAPTERS_FIX;
  if (text === null)
    return { refusal: `${id} prints video ${videoPath} without its chapter file ${file}; ${fix}` };
  try {
    const parsed = parseChapterText(text);
    if (parsed.video !== videoPath.slice(videoPath.lastIndexOf("/") + 1)) {
      return {
        refusal: `${id} prints video ${videoPath}, but its chapter file ${file} names video ${parsed.video}; ${fix}`,
      };
    }
    return { chapters: parsed.chapters.length };
  } catch (error) {
    if (!(error instanceof VideoChaptersError)) throw error;
    return {
      refusal: `${id} prints video ${videoPath}, but its chapter file ${file} is invalid (${error.issues.join(", ")}); ${fix}`,
    };
  }
}
