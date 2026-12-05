import { isRevertCommit } from "./correction-collect.ts";
import {
  EVIDENCE_ROOTS,
  EvidenceError,
  evidenceDir,
  parseEvidenceBundle,
  sameMovedRecord,
} from "./evidence.ts";
import { changeTokens, tokenCells, tokensLine } from "./metrics-tokens.ts";
import type { ChangeTokens } from "./metrics-tokens.ts";

// K-2 metrics, the per-change table: one row per first-parent commit of a branch, from git alone.
// The definitions are in `docs/architecture/metrics.md`. Everything here is pure: the CLI module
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
 * The CSV header of `aletha metrics changes`, a contract: columns are never renamed, reordered or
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
  "tokens_by_model",
  "cost_usd",
] as const;

export type ChangesColumn = (typeof CHANGES_COLUMNS)[number];

/** What git alone cannot tell; the text output ends with it without a GitHub snapshot. */
export const CHANGES_NOT_MEASURED =
  "not measured: started_at, opened_at, lead_time_hours, ci_runs, ci_flaky_runs, ci_minutes (need the GitHub API)";

/** Why no CI minutes come from a snapshot without any job data (written before fetch recorded jobs). */
export const NO_JOB_DATA =
  "the snapshot holds no job data; write it again with `aletha metrics fetch`";

/**
 * CI of a change from a GitHub snapshot: counted and flaky attempts of its PR's runs, and the
 * runner minutes of all their jobs (`metrics-ci.ts`; null when a run lacks job data).
 */
export interface ChangeCi {
  readonly runs: number;
  readonly flaky: number;
  readonly minutes: number | null;
}

/** CI counts by commit SHA; a change missing from the map is not measured. */
export type ChangesCi = ReadonlyMap<string, ChangeCi>;

/** Lead time of a change from a GitHub snapshot (`metrics-lead-time.ts`). */
export interface ChangeLeadTime {
  /** The PR's `createdAt`, `YYYY-MM-DDTHH:MM:SSZ`. */
  readonly openedAt: string;
  /** The PR's `firstCommitAt`, or `openedAt` when that is earlier; null without a first commit. */
  readonly startedAt: string | null;
  /** `mergedAt − startedAt` in hours, one decimal; null without a start or when negative. */
  readonly hours: number | null;
}

/** Lead times by commit SHA; a change missing from the map is not measured. */
export type ChangesLeadTime = ReadonlyMap<string, ChangeLeadTime>;

/** What a GitHub snapshot adds to the per-change rows; `jobData`: it holds job data at all. */
export interface ChangesGithub {
  readonly ci: ChangesCi;
  readonly leadTimes: ChangesLeadTime;
  readonly jobData: boolean;
}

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
  /** The first parent's SHA; null for the root commit, which is no change. */
  readonly parent: string | null;
  readonly subject: string;
  readonly body: string;
  /** Paths the commit adds or modifies against its first parent. */
  readonly changedPaths: readonly string[];
  /** Paths the commit deletes against its first parent. */
  readonly removedPaths: readonly string[];
}

/** The `evidence` state of a change. */
export type EvidenceState = "yes" | "invalid" | "no";

/** One merged change: a row of `aletha metrics changes`. */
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
  /** Tokens of the passing bundles' usage files (`changeTokens`); absent or null: not measured. */
  readonly tokens?: ChangeTokens | null;
}

/** One entry of a bundle folder, as `git ls-tree` reports it. */
export interface BundleEntry {
  readonly name: string;
  readonly isFile: boolean;
}

/** An `evidence.json` read at a commit: its text, the entries of its folder, its usage file. */
export interface BundleFiles {
  readonly text: string;
  readonly entries: readonly BundleEntry[];
  /** Reads the folder's usage file (#635) on demand; null without one. Called for passing bundles. */
  readonly usage?: () => string | null;
}

/** A ticket's bundle in a commit's tree: its issue `N` and the root (`EVIDENCE_ROOTS`) it sits under. */
interface BundleAt {
  readonly issue: number;
  readonly root: string;
}

/** Reads the bundle folder `dir` (`<root><N>/`) at commit `sha`; null when it is not there. */
export type BundleReader = (sha: string, dir: string) => BundleFiles | null;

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
const BUNDLE_UNDER_ROOT = /^([1-9][0-9]*)\/evidence\.json$/;
const CSV_QUOTE = /[",\r\n]/;

/** The paths of a record's `-z --name-status` tail (`\0\n<S>\0<path>\0…`) with a status in `wanted`. */
function pathsWith(tail: string, wanted: readonly string[]): string[] {
  const tokens = tail.split("\0").slice(1);
  if (tokens[0]?.startsWith("\n")) tokens[0] = tokens[0].slice(1);
  const paths: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const [status = "", path] = [tokens[i], tokens[i + 1]];
    if (wanted.includes(status) && path !== undefined) paths.push(path);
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
    parent: parents.split(" ").find((p) => p !== "") ?? null,
    subject,
    body: fields.slice(4, -1).join("\x1f"),
    changedPaths: pathsWith(record.slice(nul), ["A", "M"]),
    removedPaths: pathsWith(record.slice(nul), ["D"]),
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

/**
 * The bundles (`<root><N>/evidence.json`) among `paths`, one per issue, ascending, under the roots
 * of `roots` (literal prefixes, `EVIDENCE_ROOTS` by default; any other directory is no evidence).
 * When `paths` hold an issue's bundle under two roots, the root that comes first in `roots` wins.
 */
export function changedBundles(
  paths: readonly string[],
  roots: readonly string[] = EVIDENCE_ROOTS,
): BundleAt[] {
  const byIssue = new Map<number, BundleAt>();
  for (const root of roots) {
    for (const path of paths.filter((p) => p.startsWith(root))) {
      const issue = positive(BUNDLE_UNDER_ROOT.exec(path.slice(root.length))?.[1]);
      if (issue !== null && !byIssue.has(issue)) byIssue.set(issue, { issue, root });
    }
  }
  return [...byIssue.values()].sort((a, b) => a.issue - b.issue);
}

/**
 * Whether bundle `bundle` passes: valid JSON that `parseEvidenceBundle` accepts under its root with
 * its folder entries, every run's `exitCode` equal to its `expectExit`. `media`: a passing bundle
 * has a run artifact of kind `screenshot` or `video`.
 */
export function checkBundle(
  bundle: BundleAt,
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
    const { runs } = parseEvidenceBundle(input, bundle.issue, files.entries, bundle.root);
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

/**
 * Whether `commit` only moved `bundle` from another root: it deleted the issue's bundle under a
 * root of `removed`, and that folder held the same entries and the same `evidence.json` apart from
 * the `transcript` paths. A move is no change to the records, so it is not the commit's evidence.
 */
function onlyMoved(
  commit: LoggedCommit,
  bundle: BundleAt,
  removed: readonly BundleAt[],
  read: BundleReader,
): boolean {
  const from = removed.find(({ issue, root }) => issue === bundle.issue && root !== bundle.root);
  if (from === undefined || commit.parent === null) return false;
  const before = read(commit.parent, evidenceDir(from.issue, from.root));
  const after = read(commit.sha, evidenceDir(bundle.issue, bundle.root));
  if (before === null || after === null) return false;
  const names = ({ entries }: BundleFiles) =>
    JSON.stringify(entries.map(({ name, isFile }) => `${name}${isFile ? "" : "/"}`).sort());
  return (
    names(before) === names(after) &&
    sameMovedRecord(before.text, after.text, from.root, bundle.root)
  );
}

/**
 * The evidence columns of `commit`: one `git ls-tree` and one blob read per bundle it changed
 * under a root of `roots`, except a bundle it only moved from another root.
 */
function evidenceOf(commit: LoggedCommit, read: BundleReader, roots: readonly string[]) {
  const removed = changedBundles(commit.removedPaths, roots);
  const changed = changedBundles(commit.changedPaths, roots).filter(
    (bundle) => !onlyMoved(commit, bundle, removed, read),
  );
  const checked = changed.map((bundle) => {
    const files = read(commit.sha, evidenceDir(bundle.issue, bundle.root));
    return { issue: bundle.issue, usage: files?.usage, ...checkBundle(bundle, files) };
  });
  const passing = checked.filter(({ passes }) => passes);
  const evidence: EvidenceState =
    passing.length > 0 ? "yes" : changed.length > 0 ? "invalid" : "no";
  return {
    evidence,
    evidenceIssues: passing.map(({ issue }) => issue),
    mediaEvidence: passing.some(({ media }) => media),
    tokens: changeTokens(passing.flatMap(({ usage }) => usage?.() ?? [])),
  };
}

/**
 * The rows of `aletha metrics changes`: one per commit of `commits` (first-parent history, oldest
 * first) except the root. `read` is called only for bundles a commit added, modified or moved,
 * under the evidence roots `roots` (all of `EVIDENCE_ROOTS` by default: history keeps old roots).
 */
export function changeRows(
  commits: readonly LoggedCommit[],
  read: BundleReader,
  roots: readonly string[] = EVIDENCE_ROOTS,
): ChangeRow[] {
  const reverts = commits.map((commit) => isRevertCommit({ ...commit, date: commit.committedAt }));
  const targets = commits.map((_, i) => (reverts[i] === true ? revertTarget(commits, i) : null));
  const undoneBy = revertedBy(targets);
  const shaAt = (i: number | null | undefined) =>
    i === null || i === undefined ? null : (commits[i]?.sha ?? null);
  return commits.flatMap((commit, i) =>
    commit.parent === null
      ? []
      : [
          {
            mergedAt: commit.committedAt,
            commit: commit.sha,
            pr: prNumber(commit.subject),
            kind: reverts[i] === true ? "revert" : "change",
            ...evidenceOf(commit, read, roots),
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

/** The columns a GitHub snapshot fills, in the order text appends them to a line. */
const GITHUB_TEXT_COLUMNS = ["ci_runs", "ci_flaky_runs", "lead_time_hours", "ci_minutes"] as const;

/** The CI cells of a change with `ci`; none without it, `ci_minutes` empty without its minutes. */
function ciCells(ci: ChangeCi | undefined): Partial<Record<ChangesColumn, string>> {
  if (ci === undefined) return {};
  return {
    ci_runs: String(ci.runs),
    ci_flaky_runs: String(ci.flaky),
    ci_minutes: ci.minutes?.toFixed(1) ?? "",
  };
}

/** The lead-time cells of a change with `lead`; none without it. */
function leadTimeCells(lead: ChangeLeadTime | undefined): Partial<Record<ChangesColumn, string>> {
  if (lead === undefined) return {};
  return {
    started_at: lead.startedAt ?? "",
    opened_at: lead.openedAt,
    lead_time_hours: lead.hours?.toFixed(1) ?? "",
  };
}

/** The cells `github` fills for `row`; a column it has no data of is left out (empty). */
function githubCells(
  row: ChangeRow,
  github: ChangesGithub | null,
): Partial<Record<ChangesColumn, string>> {
  if (github === null) return {};
  return {
    ...ciCells(github.ci.get(row.commit)),
    ...leadTimeCells(github.leadTimes.get(row.commit)),
  };
}

/** The cells of `row` under `CHANGES_COLUMNS`; columns neither git nor `github` fills stay empty. */
function changeCells(row: ChangeRow, github: ChangesGithub | null): string[] {
  const measured: Partial<Record<ChangesColumn, string>> = {
    merged_at: row.mergedAt,
    commit: row.commit,
    pr: row.pr === null ? "" : String(row.pr),
    kind: row.kind,
    evidence: row.evidence,
    evidence_issues: row.evidenceIssues.join(" "),
    media_evidence: row.mediaEvidence ? "yes" : "no",
    reverted_by: row.revertedBy ?? "",
    ...tokenCells(row.tokens ?? null),
    ...githubCells(row, github),
  };
  return CHANGES_COLUMNS.map((column) => measured[column] ?? "");
}

/**
 * `aletha metrics changes --format csv`: the header, then one line per row; `github` (from a
 * GitHub snapshot) fills the CI counts, CI minutes and lead times of the changes it has.
 */
export function changesCsv(
  rows: readonly ChangeRow[],
  github: ChangesGithub | null = null,
): string {
  return formatCsv([CHANGES_COLUMNS, ...rows.map((row) => changeCells(row, github))]);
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

/**
 * The text line of `row`; its `tokens=` when it has tokens; with `github`, its CI counts and lead
 * time (`-` when not measured).
 */
function changeLine(row: ChangeRow, github: ChangesGithub | null): string {
  const line = `${row.mergedAt} ${row.commit.slice(0, 7)} ${row.pr === null ? "-" : `#${String(row.pr)}`} ${row.kind} evidence=${row.evidence} media=${row.mediaEvidence ? "yes" : "no"} reverted_by=${row.revertedBy === null ? "-" : row.revertedBy.slice(0, 7)}${row.tokens ? ` tokens=${String(row.tokens.total)}` : ""}`;
  if (github === null) return line;
  const cells = githubCells(row, github);
  const appended = GITHUB_TEXT_COLUMNS.map((column) => {
    const cell = cells[column] ?? "";
    return `${column}=${cell === "" ? "-" : cell}`;
  });
  return [line, ...appended].join(" ");
}

/**
 * The lead-time totals line: changes (`kind` `change`) with a lead time, and why the others have
 * none.
 */
function leadTimeTotals(rows: readonly ChangeRow[], leadTimes: ChangesLeadTime): string {
  const changes = rows.filter(({ kind }) => kind === "change");
  const leads = changes.flatMap(({ commit }) => leadTimes.get(commit) ?? []);
  const measured = leads.filter(({ hours }) => hours !== null).length;
  const noStart = leads.filter(({ startedAt }) => startedAt === null).length;
  const skipped = leads.length - measured - noStart;
  return `lead time: ${String(measured)} of ${String(changes.length)} changes; ${String(changes.length - leads.length)} without a snapshot PR, ${String(noStart)} without a first commit, ${String(skipped)} skipped (started after the merge)`;
}

/**
 * The CI-minutes totals line: changes (`kind` `change`) with CI minutes, and why the others have
 * none; when the snapshot holds no job data at all, the `not measured:` line saying so.
 */
function ciMinutesTotals(rows: readonly ChangeRow[], github: ChangesGithub): string {
  if (!github.jobData) return `not measured: ci_minutes (${NO_JOB_DATA})`;
  const changes = rows.filter(({ kind }) => kind === "change");
  const ci = changes.flatMap(({ commit }) => github.ci.get(commit) ?? []);
  const measured = ci.filter(({ minutes }) => minutes !== null).length;
  return `ci minutes: ${String(measured)} of ${String(changes.length)} changes; ${String(changes.length - ci.length)} without their runs in the snapshot, ${String(ci.length - measured)} with a run without job data`;
}

/**
 * `aletha metrics changes --format text`: a line per row, the totals, the tokens line, what is not
 * measured; `github` (from a GitHub snapshot) adds each change's CI counts, lead time and CI
 * minutes, and the lead-time and CI-minutes totals.
 */
export function changesText(
  rows: readonly ChangeRow[],
  github: ChangesGithub | null = null,
): string {
  const lines = rows.map((row) => changeLine(row, github));
  const t = changesTotals(rows);
  lines.push(
    `${String(t.changes)} changes, ${String(t.withEvidence)} with evidence, ${String(t.withMediaEvidence)} with media evidence, ${String(t.reverted)} reverted, ${String(t.unresolvedReverts)} unresolved reverts`,
    tokensLine(rows.filter(({ kind }) => kind === "change").map(({ tokens }) => tokens ?? null)),
  );
  if (github === null) lines.push(CHANGES_NOT_MEASURED);
  else lines.push(leadTimeTotals(rows, github.leadTimes), ciMinutesTotals(rows, github));
  return `${lines.join("\n")}\n`;
}
