import { CHANGES_NOT_MEASURED, NO_JOB_DATA, changesTotals, githubCells } from "./metrics.ts";
import type { ChangeRow, ChangesGithub, ChangesLeadTime } from "./metrics.ts";
import { changesRoundsLine, roundsText } from "./metrics-rounds.ts";
import { INCOMPLETE_TEXT, USAGE_GAPS, tokensLine } from "./metrics-tokens.ts";

// K-2 metrics, the text output of `aletha metrics changes` over the rows of `metrics.ts`. Pure; the
// definitions are in `docs/architecture/metrics.md`.

/** The columns a GitHub snapshot fills, in the order text appends them to a line. */
const GITHUB_TEXT_COLUMNS = ["ci_runs", "ci_flaky_runs", "lead_time_hours", "ci_minutes"] as const;

function tokenText(tokens: ChangeRow["tokens"]): string {
  if (!tokens) return "";
  if (tokens.total === null) {
    const why = tokens.advisory === "replay" ? USAGE_GAPS.replay : USAGE_GAPS.incomplete;
    return ` tokens=not measured (${why})`;
  }
  return ` tokens=${String(tokens.total)}${tokens.advisory === "incomplete" ? INCOMPLETE_TEXT : ""}`;
}

/**
 * The text line of `row`; its `tokens=` when it has tokens, `red_rounds=` and `test_red=` when it
 * has rounds; with `github`, its CI counts and lead time (`-` when not measured).
 */
function changeLine(row: ChangeRow, github: ChangesGithub | null): string {
  const line = `${row.mergedAt} ${row.commit.slice(0, 7)} ${row.pr === null ? "-" : `#${String(row.pr)}`} ${row.kind} evidence=${row.evidence} media=${row.mediaEvidence ? "yes" : "no"} reverted_by=${row.revertedBy === null ? "-" : row.revertedBy.slice(0, 7)}${tokenText(row.tokens)}${roundsText(row.rounds)}`;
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
 * `aletha metrics changes --format text`: a line per row, the totals, the tokens and rounds lines,
 * what is not measured; `github` (from a GitHub snapshot) adds each change's CI counts, lead time
 * and CI minutes, and the lead-time and CI-minutes totals.
 */
export function changesText(
  rows: readonly ChangeRow[],
  github: ChangesGithub | null = null,
): string {
  const lines = rows.map((row) => changeLine(row, github));
  const t = changesTotals(rows);
  const changes = rows.filter(({ kind }) => kind === "change");
  lines.push(
    `${String(t.changes)} changes, ${String(t.withEvidence)} with evidence, ${String(t.withMediaEvidence)} with media evidence, ${String(t.reverted)} reverted, ${String(t.unresolvedReverts)} unresolved reverts`,
    tokensLine(changes.map(({ tokens }) => tokens ?? null)),
    changesRoundsLine(changes.map(({ rounds }) => rounds ?? null)),
  );
  if (github === null) lines.push(CHANGES_NOT_MEASURED);
  else lines.push(leadTimeTotals(rows, github.leadTimes), ciMinutesTotals(rows, github));
  return `${lines.join("\n")}\n`;
}
