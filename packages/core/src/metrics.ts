import { isRevertCommit } from "./correction-collect.ts";
import { EVIDENCE_ROOT, EvidenceError, parseEvidenceBundle } from "./evidence.ts";

// K-2 metrics, the per-change table: one row per first-parent commit of a branch, from git alone.
// The definitions are in `docs/architecture.md`, "Metrics". Everything here is pure: the CLI module
// `metrics` runs git and hands the output in.

/**
 * The `git log --format` whose output `parseChangeLog` reads, with `-z --name-status`: the record
 * marker `\0\0\x1e`, then SHA, committer time (Unix seconds), parents, subject and body, each
 * closed by a unit separator. A commit message holds no NUL and a path is never empty, so neither
 * can contain the marker: no stored text can start a record.
 */
export const CHANGE_LOG_FORMAT = "%x00%x00%x1e%H%x1f%ct%x1f%P%x1f%s%x1f%b%x1f";
const RECORD_MARK = "\0\0\x1e";

/**
 * The CSV header of `trellis metrics changes`, a contract: columns are never renamed, reordered or
 * removed, only appended. An empty cell means "not measured", never zero.
 */
export const CHANGES_COLUMNS = [
  "merged_at",
  "commit",
  "pr",
  "kind",
  "evidence",
  "evidence_issues",
  "media_evidence",
  "reverted_by",
  "started_at",
  "opened_at",
  "lead_time_hours",
  "ci_runs",
  "ci_flaky_runs",
  "ci_minutes",
  "tokens",
] as const;

export type ChangesColumn = (typeof CHANGES_COLUMNS)[number];

/** What git alone cannot tell; the text output ends with it. */
export const CHANGES_NOT_MEASURED =
  "not measured: started_at, opened_at, lead_time_hours, ci_runs, ci_flaky_runs, ci_minutes (need the GitHub API); tokens (no data source)";

/** The last line of the text output with a GitHub snapshot (`--github`), which fills the CI counts. */
export const CHANGES_NOT_MEASURED_WITH_CI =
  "not measured: started_at, opened_at, lead_time_hours, ci_minutes (need the GitHub API); tokens (no data source)";

/** CI counts of a change from a GitHub snapshot: counted and flaky attempts of its PR's runs. */
export interface ChangeCi {
  readonly runs: number;
  readonly flaky: number;
}

/** CI counts by commit SHA; a change missing from the map is not measured. */
export type ChangesCi = ReadonlyMap<string, ChangeCi>;

/** A git log record `parseChangeLog` cannot read. */
export class MetricsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetricsError";
  }
}

/** A first-parent commit as `git log --first-parent --name-status` reports it. */
export interface LoggedCommit {
  readonly sha: string;
  /** Committer date in UTC, `YYYY-MM-DDTHH:MM:SSZ`. */
  readonly committedAt: string;
  /** No parent: the root commit, which is no change. */
  readonly root: boolean;
  readonly subject: string;
  readonly body: string;
  /** Paths the commit adds or modifies against its first parent. */
  readonly changedPaths: readonly string[];
}

/** The `evidence` state of a change. */
export type EvidenceState = "yes" | "invalid" | "no";

/** One merged change: a row of `trellis metrics changes`. */
export interface ChangeRow {
  /** Committer date in UTC, `YYYY-MM-DDTHH:MM:SSZ`; GitHub sets it to the merge time. */
  readonly mergedAt: string;
  /** Full SHA. */
  readonly commit: string;
  /** From `… (#<n>)` or `Merge pull request #<n> from …`; null otherwise. */
  readonly pr: number | null;
  readonly kind: "change" | "revert";
  readonly evidence: EvidenceState;
  /** `N` of each passing bundle the commit added or modified, ascending. */
  readonly evidenceIssues: readonly number[];
  /** A passing bundle has a run artifact of kind `screenshot` or `video`. */
  readonly mediaEvidence: boolean;
  /** Full SHA of the revert that undid this commit and is not itself reverted; null otherwise. */
  readonly revertedBy: string | null;
  /** For a revert: full SHA of the commit it reverts, null when unresolved; null for a change. */
  readonly reverts: string | null;
}

/** One entry of a bundle folder, as `git ls-tree` reports it. */
export interface BundleEntry {
  readonly name: string;
  readonly isFile: boolean;
}

/** An `evidence.json` read at a commit: its text and the entries of its folder. */
export interface BundleFiles {
  readonly text: string;
  readonly entries: readonly BundleEntry[];
}

/** Reads bundle `issue` at commit `sha`; null when it is not there. */
export type BundleReader = (sha: string, issue: number) => BundleFiles | null;

/** Totals of the text output; all but `unresolvedReverts` count changes (`kind` `change`) only. */
export interface ChangesTotals {
  readonly changes: number;
  readonly withEvidence: number;
  readonly withMediaEvidence: number;
  readonly reverted: number;
  readonly unresolvedReverts: number;
}

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const MERGE_PR = /^Merge pull request #(\d+) from /;
const SQUASH_PR = /\(#(\d+)\)$/;
const REVERTS_SHA = /^This reverts commit ([0-9a-f]{7,64})\b/gm;
const REVERTS_PR = /^Reverts [^\s/]+\/[^\s#]+#(\d+)\s*$/gm;
const REVERT_SUBJECT = /^Revert "(.*)"(?: \(#\d+\))?$/;
const BUNDLE_PATH = new RegExp(
  `^${EVIDENCE_ROOT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([1-9][0-9]*)/evidence\\.json$`,
);
const CSV_QUOTE = /[",\r\n]/;

/** The paths with status `A` or `M` of a record's `-z --name-status` tail (`\0\n<S>\0<path>\0…`). */
function addedOrModified(tail: string): string[] {
  const tokens = tail.split("\0").slice(1);
  if (tokens[0]?.startsWith("\n")) tokens[0] = tokens[0].slice(1);
  const paths: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const [status, path] = [tokens[i], tokens[i + 1]];
    if ((status === "A" || status === "M") && path !== undefined) paths.push(path);
  }
  return paths;
}

function parseRecord(record: string): LoggedCommit {
  // A message holds no NUL: the fields end at the first one, the `-z` path list follows.
  const nul = record.includes("\0") ? record.indexOf("\0") : record.length;
  const fields = record.slice(0, nul).split("\x1f");
  const [sha = "", time = "", parents = "", subject = ""] = fields;
  if (fields.length < 6 || !SHA.test(sha) || !/^\d+$/.test(time)) {
    throw new MetricsError(`unreadable git log record ${JSON.stringify(record.slice(0, 60))}`);
  }
  return {
    sha,
    // Unix seconds in UTC, without milliseconds and independent of the locale.
    committedAt: new Date(Number(time) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    root: parents.trim() === "",
    subject,
    body: fields.slice(4, -1).join("\x1f"),
    changedPaths: addedOrModified(record.slice(nul)),
  };
}

/**
 * Parses `git log --first-parent --diff-merges=first-parent --no-renames --name-status -z
 * --format=<CHANGE_LOG_FORMAT>` output, in the order git printed it. Separators in a body or path
 * stay in it.
 */
export function parseChangeLog(output: string): LoggedCommit[] {
  return output.split(RECORD_MARK).slice(1).map(parseRecord);
}

/** A positive safe integer from a regex group, else null. */
function positive(text: string | undefined): number | null {
  const value = Number(text);
  return text !== undefined && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** The PR number of a squash (`… (#<n>)`) or merge-commit (`Merge pull request #<n> from`) subject. */
export function prNumber(subject: string): number | null {
  return positive((MERGE_PR.exec(subject) ?? SQUASH_PR.exec(subject.trimEnd()))?.[1]);
}

/** The issues `N` of the `.trellis/evidence/<N>/evidence.json` files among `paths`, ascending. */
export function changedBundleIssues(paths: readonly string[]): number[] {
  const issues = paths.flatMap((path) => {
    const issue = positive(BUNDLE_PATH.exec(path)?.[1]);
    return issue === null ? [] : [issue];
  });
  return [...new Set(issues)].sort((a, b) => a - b);
}

/**
 * Whether bundle `issue` passes: valid JSON that `parseEvidenceBundle` accepts with its folder
 * entries, every run's `exitCode` equal to its `expectExit`. `media`: a passing bundle has a run
 * artifact of kind `screenshot` or `video`.
 */
export function checkBundle(
  issue: number,
  files: BundleFiles | null,
): { passes: boolean; media: boolean } {
  const failed = { passes: false, media: false };
  if (files === null) return failed;
  let input: unknown;
  try {
    input = JSON.parse(files.text);
  } catch {
    return failed;
  }
  try {
    const { runs } = parseEvidenceBundle(input, issue, files.entries);
    if (!runs.every((run) => run.exitCode === run.expectExit)) return failed;
    const media = runs.some((run) =>
      (run.artifacts ?? []).some(({ kind }) => kind === "screenshot" || kind === "video"),
    );
    return { passes: true, media };
  } catch (error) {
    if (error instanceof EvidenceError) return failed;
    throw error;
  }
}

/** Index of the only commit before `before` whose SHA starts with `prefix`, else null. */
function uniquePrefix(commits: readonly LoggedCommit[], before: number, prefix: string) {
  const found = commits.slice(0, before).flatMap((c, i) => (c.sha.startsWith(prefix) ? [i] : []));
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** Index of the latest commit before `before` that `matches`, else null. */
function latestBefore(
  commits: readonly LoggedCommit[],
  before: number,
  matches: (commit: LoggedCommit) => boolean,
): number | null {
  for (let i = before - 1; i >= 0; i--) {
    const commit = commits[i];
    if (commit !== undefined && matches(commit)) return i;
  }
  return null;
}

/** Rule 1: a body line `This reverts commit <sha>` naming an earlier commit by a unique prefix. */
function targetBySha(commits: readonly LoggedCommit[], index: number, body: string) {
  for (const [, prefix = ""] of body.matchAll(REVERTS_SHA)) {
    const found = uniquePrefix(commits, index, prefix);
    if (found !== null) return found;
  }
  return null;
}

/** Rule 2: a body line `Reverts <owner>/<repo>#<n>`, the latest earlier commit with `pr` n. */
function targetByPr(commits: readonly LoggedCommit[], index: number, body: string) {
  for (const [, n] of body.matchAll(REVERTS_PR)) {
    const pr = positive(n);
    const found = latestBefore(commits, index, (c) => pr !== null && prNumber(c.subject) === pr);
    if (found !== null) return found;
  }
  return null;
}

/**
 * The index of the commit that revert `commits[index]` reverts, by the first rule that resolves:
 * a body line `This reverts commit <sha>` (full SHA or unique prefix of an earlier commit), a
 * body line `Reverts <owner>/<repo>#<n>` (the latest earlier commit with `pr` n), a subject
 * `Revert "<s>"` (the latest earlier commit whose subject is exactly s). Null: unresolved.
 */
export function revertTarget(commits: readonly LoggedCommit[], index: number): number | null {
  const { body = "", subject = "" } = commits[index] ?? {};
  const inner = REVERT_SUBJECT.exec(subject)?.[1];
  return (
    targetBySha(commits, index, body) ??
    targetByPr(commits, index, body) ??
    (inner === undefined ? null : latestBefore(commits, index, (c) => c.subject === inner))
  );
}

/** Per commit: the index of the earliest revert of it that is not itself reverted, else null. */
function revertedBy(targets: readonly (number | null)[]): (number | null)[] {
  const byTarget = new Map<number, number[]>();
  targets.forEach((target, i) => {
    if (target !== null) byTarget.set(target, [...(byTarget.get(target) ?? []), i]);
  });
  const result: (number | null)[] = targets.map(() => null);
  // Reverts come after their targets: walking backwards, a revert's own state is final.
  for (let i = targets.length - 1; i >= 0; i--) {
    result[i] = (byTarget.get(i) ?? []).find((revert) => result[revert] === null) ?? null;
  }
  return result;
}

/** The evidence columns of `commit`: one `git ls-tree` and one blob read per changed bundle. */
function evidenceOf(commit: LoggedCommit, read: BundleReader) {
  const changed = changedBundleIssues(commit.changedPaths);
  const checked = changed.map((issue) => ({
    issue,
    ...checkBundle(issue, read(commit.sha, issue)),
  }));
  const passing = checked.filter(({ passes }) => passes);
  const evidence: EvidenceState =
    passing.length > 0 ? "yes" : changed.length > 0 ? "invalid" : "no";
  return {
    evidence,
    evidenceIssues: passing.map(({ issue }) => issue),
    mediaEvidence: passing.some(({ media }) => media),
  };
}

/**
 * The rows of `trellis metrics changes`: one per commit of `commits` (first-parent history, oldest
 * first) except the root. `read` is called only for bundles a commit added or modified.
 */
export function changeRows(commits: readonly LoggedCommit[], read: BundleReader): ChangeRow[] {
  const reverts = commits.map((commit) => isRevertCommit({ ...commit, date: commit.committedAt }));
  const targets = commits.map((_, i) => (reverts[i] === true ? revertTarget(commits, i) : null));
  const undoneBy = revertedBy(targets);
  const shaAt = (i: number | null | undefined) =>
    i === null || i === undefined ? null : (commits[i]?.sha ?? null);
  return commits.flatMap((commit, i) =>
    commit.root
      ? []
      : [
          {
            mergedAt: commit.committedAt,
            commit: commit.sha,
            pr: prNumber(commit.subject),
            kind: reverts[i] === true ? "revert" : "change",
            ...evidenceOf(commit, read),
            revertedBy: shaAt(undoneBy[i]),
            reverts: shaAt(targets[i]),
          },
        ],
  );
}

/** RFC 4180 text: one LF-terminated line per record; a field is quoted only when it must be. */
export function formatCsv(records: readonly (readonly string[])[]): string {
  const field = (value: string) =>
    CSV_QUOTE.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return records.map((record) => `${record.map(field).join(",")}\n`).join("");
}

/** The cells of `row` under `CHANGES_COLUMNS`; columns neither git nor `ci` fills stay empty. */
function changeCells(row: ChangeRow, ci: ChangesCi | null): string[] {
  const counts = ci?.get(row.commit);
  const measured: Partial<Record<ChangesColumn, string>> = {
    merged_at: row.mergedAt,
    commit: row.commit,
    pr: row.pr === null ? "" : String(row.pr),
    kind: row.kind,
    evidence: row.evidence,
    evidence_issues: row.evidenceIssues.join(" "),
    media_evidence: row.mediaEvidence ? "yes" : "no",
    reverted_by: row.revertedBy ?? "",
    ci_runs: counts === undefined ? "" : String(counts.runs),
    ci_flaky_runs: counts === undefined ? "" : String(counts.flaky),
  };
  return CHANGES_COLUMNS.map((column) => measured[column] ?? "");
}

/**
 * `trellis metrics changes --format csv`: the header, then one line per row; `ci` (from a GitHub
 * snapshot) fills `ci_runs` and `ci_flaky_runs` of the changes it has.
 */
export function changesCsv(rows: readonly ChangeRow[], ci: ChangesCi | null = null): string {
  return formatCsv([CHANGES_COLUMNS, ...rows.map((row) => changeCells(row, ci))]);
}

/** The totals line's numbers. */
export function changesTotals(rows: readonly ChangeRow[]): ChangesTotals {
  const changes = rows.filter(({ kind }) => kind === "change");
  return {
    changes: changes.length,
    withEvidence: changes.filter(({ evidence }) => evidence === "yes").length,
    withMediaEvidence: changes.filter(({ mediaEvidence }) => mediaEvidence).length,
    reverted: changes.filter(({ revertedBy }) => revertedBy !== null).length,
    unresolvedReverts: rows.filter(({ kind, reverts }) => kind === "revert" && reverts === null)
      .length,
  };
}

/** The text line of `row`; with `ci`, its CI counts (`-` when not measured). */
function changeLine(row: ChangeRow, ci: ChangesCi | null): string {
  const line = `${row.mergedAt} ${row.commit.slice(0, 7)} ${row.pr === null ? "-" : `#${String(row.pr)}`} ${row.kind} evidence=${row.evidence} media=${row.mediaEvidence ? "yes" : "no"} reverted_by=${row.revertedBy === null ? "-" : row.revertedBy.slice(0, 7)}`;
  if (ci === null) return line;
  const counts = ci.get(row.commit);
  if (counts === undefined) return `${line} ci_runs=- ci_flaky_runs=-`;
  return `${line} ci_runs=${String(counts.runs)} ci_flaky_runs=${String(counts.flaky)}`;
}

/**
 * `trellis metrics changes --format text`: a line per row, the totals, what is not measured; `ci`
 * (from a GitHub snapshot) adds each change's CI counts.
 */
export function changesText(rows: readonly ChangeRow[], ci: ChangesCi | null = null): string {
  const lines = rows.map((row) => changeLine(row, ci));
  const t = changesTotals(rows);
  lines.push(
    `${String(t.changes)} changes, ${String(t.withEvidence)} with evidence, ${String(t.withMediaEvidence)} with media evidence, ${String(t.reverted)} reverted, ${String(t.unresolvedReverts)} unresolved reverts`,
    ci === null ? CHANGES_NOT_MEASURED : CHANGES_NOT_MEASURED_WITH_CI,
  );
  return `${lines.join("\n")}\n`;
}
