import type { EvidenceRun } from "./evidence.ts";
import {
  ARTIFACT_EXTENSIONS,
  ARTIFACT_MAX_BYTES,
  EVIDENCE_FOLDER,
  EVIDENCE_FOLDER_FIX,
  parseChapterText,
  videoChaptersPath,
} from "./evidence-artifacts.ts";
import type { ArtifactFileState, ArtifactKind, EvidenceArtifact } from "./evidence-artifacts.ts";
import { printable } from "./policy.ts";
import { VideoChaptersError } from "./video-chapters.ts";
import type { VideoChapter } from "./video-chapters.ts";

// `aletha evidence page` (V-5): one self-contained, script-free HTML page with the media the runs
// of a bundle registered. The page is built later than the registration, possibly on another
// machine (CI re-runs the proofs and builds it there), so every guarantee of
// `aletha evidence artifacts` is checked again here. The rules, the refusal texts
// (`<run> <kind> <path> <cause>; <fix>`, one line) and the rendering need no file system; the
// command reads the files through a `PageProbe` and base64-encodes them (`cli/src/evidence`).

const MIB = 1024 * 1024;

/** The most raw bytes (before base64) all embedded files of one page may have together: 50 MiB. */
const PAGE_MAX_BYTES = 50 * MIB;

/** What the command prints when no run registered artifacts; it writes no page then. */
export const NO_PAGE = "page: none (no run registered artifacts)";

/** Where the page of `issue` is written, repo-relative; `.aletha/.cache/` is git-ignored. */
export function evidencePagePath(issue: number): string {
  return `.aletha/.cache/evidence/${String(issue)}/evidence-${String(issue)}.html`;
}

/** The MIME type of each kind's `data:` URI. */
const MIME: Readonly<Record<ArtifactKind, string>> = {
  screenshot: "image/png",
  video: "video/webm",
  trace: "application/zip",
};

/** Accepted first bytes of each kind: PNG signature, EBML header, zip local or empty-zip header. */
const SIGNATURES: Readonly<Record<ArtifactKind, readonly (readonly number[])[]>> = {
  screenshot: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  video: [[0x1a, 0x45, 0xdf, 0xa3]],
  trace: [
    [0x50, 0x4b, 0x03, 0x04],
    [0x50, 0x4b, 0x05, 0x06],
  ],
};

const SIGNATURE_NAMES: Readonly<Record<ArtifactKind, string>> = {
  screenshot: "a PNG file (signature 89 50 4E 47 0D 0A 1A 0A)",
  video: "a WebM file (EBML header 1A 45 DF A3)",
  trace: "a zip file (PK 03 04, or PK 05 06 when empty)",
};

/** How many first bytes `PageProbe.head` must return for the signature check. */
export const SIGNATURE_BYTES = 8;

/** One registered artifact of run `run`, in run and stored order. */
export interface PlannedMedia {
  run: EvidenceRun;
  artifact: EvidenceArtifact;
}

/** What the command reads for the checks: a file's state, its first bytes (null: unreadable), its text. */
export interface PageProbe {
  state(path: string): ArtifactFileState;
  head(path: string): Uint8Array | null;
  text(path: string): string | null;
}

/** A checked artifact: its size in bytes and, for a video, its chapters. */
export interface CheckedMedia extends PlannedMedia {
  bytes: number;
  chapters: readonly VideoChapter[];
}

/** One embedded artifact of the page: its kind, path, base64 contents and chapters. */
export interface PageMedia {
  kind: ArtifactKind;
  path: string;
  base64: string;
  chapters: readonly VideoChapter[];
}

/** One run of the page with the media it registered. */
export interface PageRun {
  run: EvidenceRun;
  media: readonly PageMedia[];
}

/** Everything the page shows; `commit` is `git rev-parse --short HEAD`. */
export interface PageInput {
  issue: number;
  commit: string;
  runs: readonly PageRun[];
  withoutMedia: readonly string[];
}

function sizeText(bytes: number): string {
  return `${(bytes / MIB).toFixed(1)} MiB (${String(bytes)} bytes)`;
}

const LIMIT_TEXT = `${String(ARTIFACT_MAX_BYTES / MIB)} MiB (${String(ARTIFACT_MAX_BYTES)} bytes)`;
const RERUN = "re-run the proof (node tools/evidence.mjs rerun), which must write the same path";
const CHAPTERS_FIX =
  "record the video with aletha drive web video start|stop, which writes the chapter file beside it, and re-run the proof";

function where({ run, artifact }: PlannedMedia): string {
  return `${run.id} ${artifact.kind} ${artifact.path}`;
}

/** The last segment of a repo-relative `path`. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Why `media` cannot be embedded by its name and place in the bundle, or null. */
function nameRefusal(media: PlannedMedia, earlier: readonly PlannedMedia[]): string | null {
  const { kind, path } = media.artifact;
  const extension = ARTIFACT_EXTENSIONS[kind];
  if (!path.endsWith(extension) || fileName(path) === extension) {
    return `${where(media)} does not end in ${extension}; a screenshot is a .png, a video a .webm, a trace a .zip: register the files the proof wrote again (aletha evidence artifacts ${media.run.id})`;
  }
  const first = earlier.find((m) => m.artifact.path === path);
  if (first === undefined) return null;
  if (first.run === media.run) {
    return `${where(media)} is listed twice in ${media.run.id}; register the files the proof wrote again (aletha evidence artifacts ${media.run.id})`;
  }
  return `${where(media)} is registered by ${first.run.id} too; each run registers its own files: let one proof write it under another --name and register again`;
}

/**
 * The artifacts of `runs` in run order (`P2` before `P10`) and stored order, and the ids of the
 * runs without artifacts.
 */
export function plannedPage(runs: readonly EvidenceRun[]): {
  media: PlannedMedia[];
  withoutMedia: string[];
} {
  const media: PlannedMedia[] = [];
  const withoutMedia: string[] = [];
  for (const run of [...runs].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))) {
    const artifacts = run.artifacts ?? [];
    if (artifacts.length === 0) withoutMedia.push(run.id);
    for (const artifact of artifacts) media.push({ run, artifact });
  }
  return { media, withoutMedia };
}

/** The default next step after each refused file state of an artifact. */
const STATE_FIXES: Readonly<Record<Exclude<ArtifactFileState["kind"], "file">, string>> = {
  missing: `${RERUN}, then build the page again`,
  symlink: `let the proof write the file itself at that path, then ${RERUN}`,
  other: RERUN,
  outside: `write the file inside the repository, then ${RERUN}`,
  evidence: `${EVIDENCE_FOLDER_FIX}, then register it again (aletha evidence artifacts <P-id>)`,
};

const STATE_CAUSES: Readonly<Record<Exclude<ArtifactFileState["kind"], "file">, string>> = {
  missing: "does not exist",
  symlink: "is a symbolic link",
  other: "is not a regular file",
  outside: "resolves outside the repository through a symbolic link",
  evidence: `resolves inside ${EVIDENCE_FOLDER}`,
};

/**
 * The size of a file in `state` (`what` names it), or why it cannot be embedded; `fix`, when
 * given, is the next step for every refusal (a chapter file's), else each state has its own.
 */
function fileBytes(
  what: string,
  state: ArtifactFileState,
  fix?: string,
): { bytes: number } | { refusal: string } {
  if (state.kind !== "file") {
    return { refusal: `${what} ${STATE_CAUSES[state.kind]}; ${fix ?? STATE_FIXES[state.kind]}` };
  }
  if (state.bytes <= ARTIFACT_MAX_BYTES) return { bytes: state.bytes };
  const next =
    fix ?? "record a shorter video or a smaller screenshot, re-run the proof and register again";
  return {
    refusal: `${what} is ${sizeText(state.bytes)}, over the limit of ${LIMIT_TEXT} per file; ${next}`,
  };
}

/** The refusal for the file of `media` when reading it fails, with the error code when known. */
export function unreadableRefusal(media: PlannedMedia, code?: string): string {
  const reason = code === undefined ? "" : ` (${code})`;
  return `${where(media)} cannot be read${reason}; ${RERUN}, so that it writes a readable file`;
}

/** Why `head`, the first bytes of the file of `media`, are not those of its kind, or null. */
function signatureRefusal(media: PlannedMedia, head: Uint8Array | null): string | null {
  const { kind } = media.artifact;
  if (head === null) return unreadableRefusal(media);
  const fits = SIGNATURES[kind].some((signature) => signature.every((b, i) => head[i] === b));
  if (fits) return null;
  return `${where(media)} is not ${SIGNATURE_NAMES[kind]}; ${RERUN}, so that it writes the file aletha drive web wrote`;
}

/** The chapters of the video `media` from its chapter file, or the refusal. */
function chaptersOf(
  media: PlannedMedia,
  probe: PageProbe,
): { chapters: VideoChapter[] } | { refusal: string } {
  const file = videoChaptersPath(media.artifact.path);
  const what = `${where(media)}: its chapter file ${file}`;
  const checked = fileBytes(what, probe.state(file), CHAPTERS_FIX);
  if ("refusal" in checked) return checked;
  const text = probe.text(file);
  if (text === null) return { refusal: `${what} cannot be read; ${CHAPTERS_FIX}` };
  try {
    const parsed = parseChapterText(text);
    const name = fileName(media.artifact.path);
    if (parsed.video === name) return { chapters: parsed.chapters };
    return { refusal: `${what} names video ${parsed.video}; ${CHAPTERS_FIX}` };
  } catch (error) {
    if (!(error instanceof VideoChaptersError)) throw error;
    return { refusal: `${what} is invalid (${error.issues.join(", ")}); ${CHAPTERS_FIX}` };
  }
}

/**
 * `media` checked again through `probe` before anything is read in full: a regular file inside the
 * repository, no symbolic link, at most 25 MiB, starting with its kind's bytes; a video's chapter
 * file passes the same file checks, parses and names the video. Or the refusal.
 */
export function checkedMedia(
  media: PlannedMedia,
  probe: PageProbe,
): CheckedMedia | { refusal: string } {
  const file = fileBytes(where(media), probe.state(media.artifact.path));
  if ("refusal" in file) return file;
  const signature = signatureRefusal(media, probe.head(media.artifact.path));
  if (signature !== null) return { refusal: signature };
  if (media.artifact.kind !== "video") return { ...media, bytes: file.bytes, chapters: [] };
  const chapters = chaptersOf(media, probe);
  if ("refusal" in chapters) return chapters;
  return { ...media, bytes: file.bytes, chapters: chapters.chapters };
}

/** The refusal when `media` together are over `PAGE_MAX_BYTES` raw bytes, or null. */
export function pageSizeRefusal(media: readonly CheckedMedia[]): string | null {
  const total = media.reduce((sum, m) => sum + m.bytes, 0);
  if (total <= PAGE_MAX_BYTES) return null;
  const largest = media.reduce((a, b) => (b.bytes > a.bytes ? b : a));
  const limit = `${String(PAGE_MAX_BYTES / MIB)} MiB (${String(PAGE_MAX_BYTES)} bytes)`;
  return `the embedded files total ${sizeText(total)}, over the limit of ${limit} per page (raw bytes before base64; the largest is ${where(largest)} at ${sizeText(largest.bytes)}); register fewer or smaller files`;
}

/**
 * Every artifact of `media` (from `plannedPage`) checked in that order, by name (extension, path
 * registered twice) and through `probe` (`checkedMedia`), then all of them against the page limit.
 * The first refusal in run and stored order wins.
 */
export function checkedPage(
  media: readonly PlannedMedia[],
  probe: PageProbe,
): { media: CheckedMedia[] } | { refusal: string } {
  const checked: CheckedMedia[] = [];
  for (const [index, item] of media.entries()) {
    const named = nameRefusal(item, media.slice(0, index));
    if (named !== null) return { refusal: named };
    const result = checkedMedia(item, probe);
    if ("refusal" in result) return result;
    checked.push(result);
  }
  const tooBig = pageSizeRefusal(checked);
  return tooBig === null ? { media: checked } : { refusal: tooBig };
}

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** `text` safe as HTML text and as a double-quoted attribute value. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** `~m:ss` of `atMs`, seconds rounded down. */
export function chapterTime(atMs: number): string {
  const seconds = Math.floor(atMs / 1000);
  return `~${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The exact Content-Security-Policy of the page: nothing but embedded media and inline style. */
export const PAGE_CSP =
  "default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'";

const STYLE = [
  "body{font-family:system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;color:#1f2328;line-height:1.5}",
  "section{border-top:1px solid #d0d7de;padding-top:1rem;margin-top:1.5rem}",
  "video,img{display:block;max-width:100%;border:1px solid #d0d7de}",
  "pre{background:#f6f8fa;padding:.5rem;overflow-x:auto;white-space:pre-wrap}",
  "figure{margin:1rem 0}",
  ".note{color:#59636e;font-size:.9rem}",
].join("");

/** One artifact as a page shows it: `src` is a URL the page's own code made, never the bundle's. */
export interface ShownMedia {
  readonly kind: ArtifactKind;
  readonly path: string;
  readonly src: string;
  readonly chapters: readonly VideoChapter[];
}

/** `text` as `escapeHtml` gives it, with control and direction characters shown as `\\u{…}`. */
const shownHtml = (text: string) => escapeHtml(printable(text));

/** The embedded contents of `media` as a URL. */
export function dataUri(media: Pick<PageMedia, "kind" | "base64">): string {
  return `data:${MIME[media.kind]};base64,${media.base64}`;
}

function chapterList(chapters: readonly VideoChapter[]): string {
  if (chapters.length === 0) return `<p class="note">No chapters.</p>`;
  const items = chapters.map(
    (c) => `<li><code>${chapterTime(c.atMs)}</code> ${shownHtml(c.title)}</li>`,
  );
  return [
    `<p class="note">Chapters (times approximate: measured by Aletha, not the video clock; the titles are also shown in the video). Drag the timeline to a time; the page has no script to jump there.</p>`,
    `<ol>${items.join("")}</ol>`,
  ].join("\n");
}

/**
 * One artifact of run `id` as a figure: a video with controls and its chapters as text, a
 * screenshot, or a trace to download. Shared with the cockpit's evidence view.
 */
export function mediaHtml(id: string, media: ShownMedia): string {
  const src = escapeHtml(media.src);
  const name = shownHtml(fileName(media.path));
  const caption = `<figcaption><code>${shownHtml(media.path)}</code></figcaption>`;
  switch (media.kind) {
    case "video":
      return `<figure><video aria-label="Video ${name} of ${escapeHtml(id)}" controls preload="metadata" src="${src}"></video>\n${caption}\n${chapterList(media.chapters)}</figure>`;
    case "screenshot":
      return `<figure><img src="${src}" alt="${escapeHtml(id)} ${name}">\n${caption}</figure>`;
    case "trace": {
      const download = `${escapeHtml(id)}-${name}`;
      return `<figure><a href="${src}" download="${download}">Download trace ${name}</a>\n${caption}\n<p class="note">Open it with <code>npx playwright show-trace ${download}</code>.</p></figure>`;
    }
  }
}

function runHtml({ run, media }: PageRun): string {
  const id = escapeHtml(run.id);
  return [
    `<section id="${id}">`,
    `<h2>${id}</h2>`,
    `<p>${escapeHtml(run.claim)}</p>`,
    `<pre><code>${escapeHtml(run.command)}</code></pre>`,
    `<p class="note">Exit ${String(run.exitCode)} (expected ${String(run.expectExit)})</p>`,
    ...media.map((m) => mediaHtml(run.id, { ...m, src: dataUri(m) })),
    `</section>`,
  ].join("\n");
}

/**
 * The page: header with issue and commit, the runs without media by id, then each run with media
 * in the given order. No script, no attribute value other than a `data:` URI, every text from the
 * bundle and the chapter files escaped; the same input gives the same string.
 */
export function renderEvidencePage(input: PageInput): string {
  const issue = String(input.issue);
  const without =
    input.withoutMedia.length === 0
      ? ""
      : `<p class="note">Runs without media: ${input.withoutMedia.map(escapeHtml).join(", ")}; their transcripts are in the PR's Evidence section.</p>\n`;
  return [
    "<!doctype html>",
    `<html lang="en">`,
    "<head>",
    `<meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<link rel="icon" href="data:,">`,
    `<title>Evidence for #${issue}</title>`,
    `<style>${STYLE}</style>`,
    "</head>",
    "<body>",
    `<header><h1>Evidence for #${issue}</h1>`,
    `<p class="note">Commit <code>${escapeHtml(input.commit)}</code>, built by <code>aletha evidence page</code>.</p>`,
    `${without}</header>`,
    ...input.runs.map(runHtml),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
