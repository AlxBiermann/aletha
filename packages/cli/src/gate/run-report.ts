/**
 * One check's result, the shapes of Stage 0's former check results: green, skipped for `reason`,
 * or red with its output (stdout and stderr interleaved), an optional `reason` line the runner
 * adds (the check timed out, was not run, was killed or could not start), and the `fix` line to
 * print.
 * `unfinished`: red because the gate's budget ended before the check did (it timed out, or it or
 * its autofix was never started), not because of anything it found.
 * `unjudged`: red without a verdict of the check: it could not start, was killed or was stopped.
 */
export type CheckResult =
  | { readonly id: string; readonly status: "pass" }
  | { readonly id: string; readonly status: "skip"; readonly reason: string }
  | {
      readonly id: string;
      readonly status: "fail";
      readonly output: string;
      readonly reason?: string | undefined;
      readonly fix?: string | undefined;
      readonly unfinished?: true;
      readonly unjudged?: true;
    };

type FailResult = Extract<CheckResult, { status: "fail" }>;

/** A check's result with its wall time in seconds (0 for a check that never started). */
export type TimedResult = CheckResult & { readonly seconds: number };

const MAX_OUTPUT_LINES = 40;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

/**
 * A red check's output as report lines: ANSI codes stripped, CRLF normalised, trimmed, at most
 * 40 lines plus a count of the rest, `(no output)` when empty, as Stage 0's former `outputExcerpt`.
 */
function outputExcerpt(output: string): string[] {
  const lines = output.replace(ANSI, "").replace(/\r\n/g, "\n").trim().split("\n");
  if (lines.length === 1 && lines[0] === "") return ["(no output)"];
  if (lines.length <= MAX_OUTPUT_LINES) return lines;
  return [
    ...lines.slice(0, MAX_OUTPUT_LINES),
    `… ${String(lines.length - MAX_OUTPUT_LINES)} more lines (run the check alone to see all)`,
  ];
}

/**
 * The detail lines of a red check: its output excerpt, then the runner's reason, which the
 * 40-line cap never hides; a check with a reason and no output shows only the reason. The report
 * prints them under `✖ <id>`; the results file (`run-result.ts`) stores them as `lines`.
 */
export function failLines({ output, reason, fix }: FailResult): string[] {
  const lines =
    reason === undefined
      ? outputExcerpt(output)
      : [...(output.trim() === "" ? [] : outputExcerpt(output)), reason];
  return fix === undefined ? lines : [...lines, `fix: ${fix}`];
}

/** The check's report line; with `durations`, followed by its seconds: `✔ test (12.3 s)`. */
function statusLine(result: TimedResult, durations: boolean): string {
  let line = `✖ ${result.id}`;
  if (result.status === "pass") line = `✔ ${result.id}`;
  else if (result.status === "skip") line = `– ${result.id} (${result.reason})`;
  return durations ? `${line} (${result.seconds.toFixed(1)} s)` : line;
}

/**
 * The gate report in the layout of Stage 0's former runner (removed in #404): one line per check
 * (`✔`, `✖`, or `– id (reason)` for a skip), with `durations` each followed by ` (<seconds> s)`,
 * then each red check's output and `fix:` line, then `gate: GREEN` or
 * `gate: RED (<ids>)`, naming the red checks only.
 */
export function renderReport(results: readonly TimedResult[], durations = false): string {
  const lines = results.map((result) => statusLine(result, durations));
  const red = results.filter(
    (result): result is TimedResult & FailResult => result.status === "fail",
  );
  for (const result of red) lines.push("", `✖ ${result.id}`, ...failLines(result));
  const ids = red.map(({ id }) => id).join(", ");
  lines.push("", red.length === 0 ? "gate: GREEN" : `gate: RED (${ids})`);
  return lines.join("\n");
}
