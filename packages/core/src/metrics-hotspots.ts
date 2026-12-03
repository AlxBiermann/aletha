import type { ViolationCounts } from "./baseline.ts";
import { EVIDENCE_ROOTS } from "./evidence.ts";
import { addDays } from "./metrics-summary.ts";
import { formatCsv } from "./metrics.ts";
import type { LoggedCommit } from "./metrics.ts";

// K-2 metrics, hotspots: the files the merged changes of a window keep landing in, next to their
// size and their baseline violations. Pure; the definitions are in
// `docs/architecture/metrics-hotspots.md`. Text and CSV are both rendered from `hotspots`.

/**
 * The CSV header of `aletha metrics hotspots`, a contract: columns are never renamed, reordered
 * or removed, only appended. An empty `violations` cell means "not measured", never zero.
 */
const HOTSPOTS_COLUMNS = ["path", "changes", "bytes", "violations"] as const;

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
}

/** What `hotspots` reads: the log, the tree and baseline of the ref, and the checked window. */
interface HotspotsInput {
  /** The first-parent history of the ref, as `parseChangeLog` returns it. */
  readonly commits: readonly LoggedCommit[];
  /** The regular files in the tree of the ref. */
  readonly files: readonly HotspotFile[];
  /** The counts of the ref's `.aletha/baseline.json`; null without a readable one. */
  readonly counts: ViolationCounts | null;
  /** The last day, `YYYY-MM-DD` (UTC). */
  readonly until: string;
  /** Days in the window, ending with `until`. */
  readonly window: number;
  /** Paths under these roots are left out: every PR adds its bundle there. */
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
}

/** The sum of every rule's count of `path` in `counts`; 0 for a file it does not list. */
function violationsOf(counts: ViolationCounts, path: string): number {
  let sum = 0;
  for (const count of counts.get(path)?.values() ?? []) sum += count;
  return sum;
}

/**
 * The changes of `commits` whose committer day lies in `[first, until]` (the root is no change),
 * and per path one of them added or modified, outside `roots`, how many did.
 */
function windowTouches(
  commits: readonly LoggedCommit[],
  first: string,
  until: string,
  roots: readonly string[],
): { changes: number; touched: Map<string, number> } {
  const touched = new Map<string, number>();
  let changes = 0;
  for (const commit of commits) {
    const day = commit.committedAt.slice(0, 10);
    if (commit.parent === null || day < first || day > until) continue;
    changes += 1;
    for (const path of new Set(commit.changedPaths)) {
      if (roots.some((root) => path.startsWith(root))) continue;
      touched.set(path, (touched.get(path) ?? 0) + 1);
    }
  }
  return { changes, touched };
}

/**
 * The rows of the window `[until − window + 1, until]` (committer day in UTC): one per path a
 * change of the window added or modified that is a regular file at the ref and lies under no
 * root of `roots`; ordered by `changes` and `bytes` descending, then `path` by code unit.
 */
export function hotspots(input: HotspotsInput): Hotspots {
  const { commits, files, counts, until, window, roots = EVIDENCE_ROOTS } = input;
  const first = addDays(until, 1 - window);
  const sizes = new Map(files.map((file) => [file.path, file.size]));
  const { changes, touched } = windowTouches(commits, first, until, roots);
  const rows: HotspotRow[] = [];
  let gone = 0;
  for (const [path, count] of touched) {
    const bytes = sizes.get(path);
    if (bytes === undefined) {
      gone += 1;
      continue;
    }
    const violations = counts === null ? null : violationsOf(counts, path);
    rows.push({ path, changes: count, bytes, violations });
  }
  // Paths are unique, so the last key never ties.
  rows.sort((a, b) => b.changes - a.changes || b.bytes - a.bytes || (a.path < b.path ? -1 : 1));
  return { first, until, window, changes, rows, gone, measured: counts !== null };
}

/** The CSV of `aletha metrics hotspots`: the header, then every row; empty for not measured. */
export function hotspotsCsv({ rows }: Hotspots): string {
  return formatCsv([
    HOTSPOTS_COLUMNS,
    ...rows.map(({ path, changes, bytes, violations }) => [
      path,
      String(changes),
      String(bytes),
      violations === null ? "" : String(violations),
    ]),
  ]);
}

/**
 * The text of `aletha metrics hotspots` at the commit `sha`: the window line, the first
 * `TEXT_ROWS` rows (`-` for an empty cell), then the lines that apply: how many rows the CSV adds,
 * how many changed paths are gone, and that the violations were not measured.
 */
export function hotspotsText(result: Hotspots, sha: string): string {
  const { first, until, window, changes, rows, gone, measured } = result;
  const sha7 = sha.slice(0, 7);
  const days = `${String(window)} ${window === 1 ? "day" : "days"}`;
  const lines = [
    `hotspots: ${first} to ${until} (${days}) at ${sha7}: ${String(changes)} changes, ${String(rows.length)} files`,
    ...rows.slice(0, TEXT_ROWS).map(({ path, changes: n, bytes, violations }) => {
      // A path with a control character prints as a JSON string.
      const shown = /\p{Cc}/u.test(path) ? JSON.stringify(path) : path;
      const cell = violations === null ? "-" : String(violations);
      return `${shown} changes=${String(n)} bytes=${String(bytes)} violations=${cell}`;
    }),
  ];
  if (rows.length > TEXT_ROWS) {
    lines.push(`${String(rows.length - TEXT_ROWS)} more files (--format csv lists all)`);
  }
  if (gone > 0)
    lines.push(`${String(gone)} changed paths are no longer a regular file in the tree`);
  if (!measured) {
    lines.push(`not measured: violations (no readable .aletha/baseline.json at ${sha7})`);
  }
  return `${lines.join("\n")}\n`;
}
