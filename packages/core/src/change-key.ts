// The change key of a ticket branch (#263, #192): what the branch changes, file by file, as its own
// hunks with `CONTEXT_LINES` lines of context against its merge base with origin/main, each hunk
// with the place it sits at. A proof run's `changeHash` holds it. The reference is Stage 0's
// `tools/lib/change-key.mjs` (`changeKey`); the product computes the same string byte for byte,
// pinned by the cases in `packages/cli/src/evidence/change-key.test.ts`. Pure: git's answers (the
// sides of each file, its blobs and diff) and sha256 are handed in by the caller.

/** Lines of context around each hunk: what decides "next to" (and what a reviewer is shown). */
export const CONTEXT_LINES = 3;

/** One side of a file: git's mode (`100644`, `100755`, `120000`, `160000`) and object id. */
export interface ChangeSide {
  readonly mode: string;
  readonly oid: string;
}

/** sha256 of `text` (UTF-8) as 64 lowercase hex characters; injected so `core` needs no builtins. */
export type Sha256 = (text: string) => string;

/** What `fileHunks` asks git: a blob's text (UTF-8) and a blob-to-blob diff with pinned options. */
export interface BlobReader {
  readonly blob: (oid: string) => string;
  readonly diff: (before: string, after: string) => string;
}

/** One file the branch changes: its sides at the merge base and now (null: absent) and its hunks. */
export interface ChangedFile {
  readonly path: string;
  readonly before: ChangeSide | null;
  readonly after: ChangeSide | null;
  /** `hunkText` of the file, or null when it is not text on both sides (`fileHunks`). */
  readonly hunks: string | null;
}

const REGULAR: readonly string[] = ["100644", "100755"];
const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+/;

/**
 * Whether a blob's text (read as UTF-8) counts as binary: it holds a NUL byte, or U+FFFD, which is
 * where decoding replaced bytes that are not UTF-8 (two different invalid bytes would read the
 * same); a real U+FFFD only costs a whole-file entry.
 */
export function isBinary(text: string): boolean {
  return text.includes("\0") || text.includes("\uFFFD");
}

/**
 * Which match of `window` (lines) in `lines` starts at line `start` (1-based), counting from 0;
 * 0 for an empty window, -1 when none starts there.
 */
function occurrence(lines: readonly string[], window: readonly string[], start: number): number {
  if (window.length === 0) return 0;
  let seen = 0;
  for (let at = 0; at + window.length <= lines.length; at++) {
    if (!window.every((line, i) => lines[at + i] === line)) continue;
    if (at === start - 1) return seen;
    seen++;
  }
  return -1;
}

/** The hunks of a diff's lines from the first `@@` on: `[{ start, body }]`. */
function splitHunks(lines: readonly string[]): { start: number; body: string[] }[] {
  const hunks: { start: number; body: string[] }[] = [];
  for (const line of lines) {
    const header = HUNK_HEADER.exec(line);
    if (header) hunks.push({ start: Number(header[1]), body: [] });
    else hunks.at(-1)?.body.push(line);
  }
  return hunks;
}

/**
 * The hunks of a one-file `git diff` output against `base`, the old side's text: each hunk header
 * becomes `@@ <k>`, `k` counting which place in `base` that holds the hunk's old side (context and
 * removed lines) the hunk sits at, so neither line numbers nor the function name count, yet moving
 * a hunk to another place with the same lines around it does; every other line verbatim. `""`
 * without hunks.
 */
export function hunkText(diff: string, base: string): string {
  const lines = diff.split("\n");
  const first = lines.findIndex((line) => line.startsWith("@@"));
  if (first === -1) return "";
  const baseLines = base.split("\n");
  return splitHunks(lines.slice(first))
    .map(({ start, body }) => {
      const old = body.filter((l) => l.startsWith(" ") || l.startsWith("-")).map((l) => l.slice(1));
      return [`@@ ${String(occurrence(baseLines, old, start))}`, ...body].join("\n");
    })
    .join("\n");
}

/**
 * The hunks of a file from its two sides: null unless both are regular files whose blobs are text
 * (`isBinary`); `""` when both hold the same blob; else `hunkText` of git's diff of the two blobs.
 */
export function fileHunks(
  before: ChangeSide | null,
  after: ChangeSide | null,
  git: BlobReader,
): string | null {
  if (before === null || after === null) return null;
  if (!REGULAR.includes(before.mode) || !REGULAR.includes(after.mode)) return null;
  if (before.oid === after.oid) return "";
  const base = git.blob(before.oid);
  if (isBinary(base) || isBinary(git.blob(after.oid))) return null;
  return hunkText(git.diff(before.oid, after.oid), base);
}

/**
 * The key entry of one file. Added: the whole new content; deleted: the whole old content; binary,
 * symlink or a type change: both sides whole; text: both modes and the sha256 of the hunks.
 */
export function fileEntry(file: ChangedFile, sha256: Sha256): string {
  const { before, after, hunks } = file;
  if (before === null) return after === null ? "absent" : `add ${after.mode} ${after.oid}`;
  if (after === null) return `delete ${before.mode} ${before.oid}`;
  if (hunks === null) return `whole ${before.mode} ${before.oid} ${after.mode} ${after.oid}`;
  return `diff ${before.mode} ${after.mode} ${sha256(hunks)}`;
}

/**
 * The change key of `files`: sha256 over one line `<path>\0<fileEntry>\n` per file, sorted by path
 * (UTF-16 code units, as Stage 0's `hashEntries` sorts). No file: the sha256 of the empty string.
 */
export function changeKey(files: readonly ChangedFile[], sha256: Sha256): string {
  const lines = files.map((file) => ({ path: file.path, entry: fileEntry(file, sha256) }));
  lines.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return sha256(lines.map(({ path, entry }) => `${path}\0${entry}\n`).join(""));
}

/**
 * Why a run recorded with `changeHash` is stale against the branch's change key `current`, or
 * null when it is current. A run without `changeHash` (recorded before it existed) is stale.
 */
export function staleReason(changeHash: string | undefined, current: string): string | null {
  if (changeHash === undefined) return "recorded without changeHash";
  if (changeHash === current) return null;
  return `the branch's own change differs from when it ran (its edit, or a merge of main inside or within ${String(CONTEXT_LINES)} lines of its hunks; changeHash differs)`;
}
