import type { ViolationCounts } from "./baseline.ts";
import { EVIDENCE_ROOTS } from "./evidence.ts";
import { addDays } from "./metrics-summary.ts";
import { formatCsv } from "./metrics.ts";
import type { LoggedCommit } from "./metrics.ts";
import { MUST_RESOLVE, ReviewError, parseReviewRecord, reviewRecordIssue } from "./review.ts";

// K-2 metrics, hotspots: the files the merged changes of a window keep landing in, next to their
// size, their baseline violations and the review findings against them. Pure; the definitions
// are in `docs/architecture/metrics-hotspots.md`. Text and CSV are both rendered from `hotspots`.

/**
 * The CSV header of `aletha metrics hotspots`, a contract: columns are never renamed, reordered
 * or removed, only appended. An empty `violations` or `findings` cell means "not measured",
 * never zero.
 */
const HOTSPOTS_COLUMNS = ["path", "changes", "bytes", "violations", "findings"] as const;

/** Rows the text output lists; `--format csv` lists all. */
const TEXT_ROWS = 20;

/** One regular file in the tree of the ref: its repo-relative path and size in bytes. */
interface HotspotFile {
  readonly path: string;
  readonly size: number;
}

/** One file of the window: a row of `aletha metrics hotspots`. */
interface HotspotRow {
  readonly path: string;
  /** The changes of the window that added or modified the file. */
  readonly changes: number;
  /** The size of the file at the ref. */
  readonly bytes: number;
  /** The sum of the file's counts in the baseline; null when no baseline was readable. */
  readonly violations: number | null;
  /** Blocker and major findings against the file; null when the window merged no review record. */
  readonly findings: number | null;
}

/**
 * Reads the texts of `paths` from the tree of the ref, by path; a path it does not return (not in
 * the tree, over its bounds, unreadable) counts as not read.
 */
type ReviewReader = (paths: readonly string[]) => Readonly<Record<string, string>>;

/** What `hotspots` reads: the log, the tree and baseline of the ref, and the checked window. */
interface HotspotsInput {
  /** The first-parent history of the ref, as `parseChangeLog` returns it. */
  readonly commits: readonly LoggedCommit[];
  /** The regular files in the tree of the ref. */
  readonly files: readonly HotspotFile[];
  /** The counts of the ref's `.aletha/baseline.json`; null without a readable one. */
  readonly counts: ViolationCounts | null;
  /** Reads the review records the window merged, once, with all their paths. */
  readonly readReviews: ReviewReader;
  /** The last day, `YYYY-MM-DD` (UTC). */
  readonly until: string;
  /** Days in the window, ending with `until`. */
  readonly window: number;
  /** Paths under these roots are left out of the rows: every PR adds its bundle there. */
  readonly roots?: readonly string[];
}

/** The hotspots of a window: its days, its changes, the rows in order, and the paths gone since. */
interface Hotspots {
  readonly first: string;
  readonly until: string;
  readonly window: number;
  /** The changes (first-parent commits but the root, reverts included) of the window. */
  readonly changes: number;
  readonly rows: readonly HotspotRow[];
  /** Changed paths of the window that are no regular file in the tree of the ref. */
  readonly gone: number;
  /** Whether the violations were measured (a readable baseline at the ref). */
  readonly measured: boolean;
  /** The review records the window merged, and how many of them were read and parsed. */
  readonly reviews: { readonly merged: number; readonly read: number };
}

/** What the changes of a window touched. */
interface WindowTouches {
  readonly changes: number;
  /** Per path outside the evidence roots, the changes that added or modified it. */
  readonly touched: ReadonlyMap<string, number>;
  /** The review records the changes merged: per issue, its latest path. */
  readonly reviews: ReadonlyMap<number, string>;
}

/** The sum of every rule's count of `path` in `counts`; 0 for a file it does not list. */
function violationsOf(counts: ViolationCounts, path: string): number {
  let sum = 0;
  for (const count of counts.get(path)?.values() ?? []) sum += count;
  return sum;
}

/**
 * Notes the review records `commit` added or modified in `reviews` (issue to its latest path). A
 * record the same commit removes under another root was moved, not merged (`--no-renames` shows a
 * move as an addition): it follows the move when the window merged it before, and is left out
 * otherwise, so a move never pulls older findings into the window.
 */
function noteReviews(
  commit: LoggedCommit,
  roots: readonly string[],
  reviews: Map<number, string>,
): void {
  const moved = new Set(
    commit.removedPaths.flatMap((path) => reviewRecordIssue(path, roots) ?? []),
  );
  for (const path of commit.changedPaths) {
    const issue = reviewRecordIssue(path, roots);
    if (issue !== null && (!moved.has(issue) || reviews.has(issue))) reviews.set(issue, path);
  }
}

/**
 * The changes of `commits` whose committer day lies in `[first, until]` (the root is no change),
 * per path one of them added or modified, outside `roots`, how many did, and the review records
 * under `roots` they merged.
 */
function windowTouches(
  commits: readonly LoggedCommit[],
  first: string,
  until: string,
  roots: readonly string[],
): WindowTouches {
  const touched = new Map<string, number>();
  const reviews = new Map<number, string>();
  let changes = 0;
  for (const commit of commits) {
    const day = commit.committedAt.slice(0, 10);
    if (commit.parent === null || day < first || day > until) continue;
    changes += 1;
    noteReviews(commit, roots, reviews);
    for (const path of new Set(commit.changedPaths)) {
      if (roots.some((root) => path.startsWith(root))) continue;
      touched.set(path, (touched.get(path) ?? 0) + 1);
    }
  }
  return { changes, touched, reviews };
}

/**
 * Per file, the blocker and major findings of the review records `reviews` (issue to path) whose
 * text `texts` holds and that parse; and how many did.
 */
function mustResolveFindings(
  reviews: ReadonlyMap<number, string>,
  texts: Readonly<Record<string, string>>,
): { perFile: Map<string, number>; read: number } {
  const perFile = new Map<string, number>();
  let read = 0;
  for (const [issue, path] of reviews) {
    const text = texts[path];
    if (text === undefined) continue;
    let findings;
    try {
      ({ findings } = parseReviewRecord(JSON.parse(text), issue));
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof ReviewError) continue;
      throw error;
    }
    read += 1;
    for (const { severity, file } of findings) {
      if (MUST_RESOLVE.includes(severity)) perFile.set(file, (perFile.get(file) ?? 0) + 1);
    }
  }
  return { perFile, read };
}

/**
 * The rows of the window `[until − window + 1, until]` (committer day in UTC): one per path a
 * change of the window added or modified that is a regular file at the ref and lies under no
 * root of `roots`; ordered by `changes` and `bytes` descending, then `path` by code unit.
 */
export function hotspots(input: HotspotsInput): Hotspots {
  const { commits, files, counts, readReviews, until, window, roots = EVIDENCE_ROOTS } = input;
  const first = addDays(until, 1 - window);
  const sizes = new Map(files.map((file) => [file.path, file.size]));
  const { changes, touched, reviews } = windowTouches(commits, first, until, roots);
  const texts = reviews.size === 0 ? {} : readReviews([...reviews.values()]);
  const { perFile, read } = mustResolveFindings(reviews, texts);
  const rows: HotspotRow[] = [];
  let gone = 0;
  for (const [path, count] of touched) {
    const bytes = sizes.get(path);
    if (bytes === undefined) {
      gone += 1;
      continue;
    }
    const violations = counts === null ? null : violationsOf(counts, path);
    // Nothing read, nothing measured: an empty cell, never a zero.
    const findings = read === 0 ? null : (perFile.get(path) ?? 0);
    rows.push({ path, changes: count, bytes, violations, findings });
  }
  // Paths are unique, so the last key never ties.
  rows.sort((a, b) => b.changes - a.changes || b.bytes - a.bytes || (a.path < b.path ? -1 : 1));
  const merged = reviews.size;
  return {
    first,
    until,
    window,
    changes,
    rows,
    gone,
    measured: counts !== null,
    reviews: { merged, read },
  };
}

/** A cell of an optional count: empty when not measured. */
const cell = (value: number | null, empty: string) => (value === null ? empty : String(value));

/** The CSV of `aletha metrics hotspots`: the header, then every row; empty for not measured. */
export function hotspotsCsv({ rows }: Hotspots): string {
  return formatCsv([
    HOTSPOTS_COLUMNS,
    ...rows.map(({ path, changes, bytes, violations, findings }) => [
      path,
      String(changes),
      String(bytes),
      cell(violations, ""),
      cell(findings, ""),
    ]),
  ]);
}

/**
 * The text of `aletha metrics hotspots` at the commit `sha`: the window line, the first
 * `TEXT_ROWS` rows (`-` for an empty cell), then the lines that apply: how many rows the CSV adds,
 * how many changed paths are gone, how many review records were read, and what was not measured.
 */
export function hotspotsText(result: Hotspots, sha: string): string {
  const { first, until, window, changes, rows, gone, measured, reviews } = result;
  const sha7 = sha.slice(0, 7);
  const days = `${String(window)} ${window === 1 ? "day" : "days"}`;
  const lines = [
    `hotspots: ${first} to ${until} (${days}) at ${sha7}: ${String(changes)} changes, ${String(rows.length)} files`,
    ...rows.slice(0, TEXT_ROWS).map(({ path, changes: n, bytes, violations, findings }) => {
      // A path with a control character prints as a JSON string.
      const shown = /\p{Cc}/u.test(path) ? JSON.stringify(path) : path;
      return `${shown} changes=${String(n)} bytes=${String(bytes)} violations=${cell(violations, "-")} findings=${cell(findings, "-")}`;
    }),
  ];
  if (rows.length > TEXT_ROWS) {
    lines.push(`${String(rows.length - TEXT_ROWS)} more files (--format csv lists all)`);
  }
  if (gone > 0)
    lines.push(`${String(gone)} changed paths are no longer a regular file in the tree`);
  if (reviews.read < reviews.merged) {
    lines.push(`review records: ${String(reviews.read)} of ${String(reviews.merged)} read`);
  }
  if (!measured) {
    lines.push(`not measured: violations (no readable .aletha/baseline.json at ${sha7})`);
  }
  if (reviews.merged === 0) {
    lines.push("not measured: findings (no review record merged in the window)");
  } else if (reviews.read === 0) {
    lines.push("not measured: findings (no review record of the window could be read)");
  }
  return `${lines.join("\n")}\n`;
}
