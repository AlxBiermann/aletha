import type { GateCheck } from "@trellis/core";

/** One check's result: green on exit 0; `output` is stdout and stderr interleaved. */
export interface CheckResult {
  readonly check: GateCheck;
  readonly green: boolean;
  readonly output: string;
}

const MAX_OUTPUT_LINES = 40;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

/**
 * A red check's output as report lines: ANSI codes stripped, CRLF normalised, trimmed, at most
 * 40 lines plus a count of the rest, `(no output)` when empty. Same as Stage 0's `outputExcerpt`.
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
 * The gate report in Stage 0's layout (`tools/gate/run.mjs`): one line per check, then each red
 * check's output and `fix:` line, then `gate: GREEN` or `gate: RED (<ids>)`.
 */
export function renderReport(results: readonly CheckResult[]): string {
  const lines = results.map(({ check, green }) => `${green ? "✔" : "✖"} ${check.id}`);
  const red = results.filter((result) => !result.green);
  for (const { check, output } of red) {
    lines.push("", `✖ ${check.id}`, ...outputExcerpt(output));
    if (check.fix !== undefined) lines.push(`fix: ${check.fix}`);
  }
  const ids = red.map(({ check }) => check.id).join(", ");
  lines.push("", red.length === 0 ? "gate: GREEN" : `gate: RED (${ids})`);
  return lines.join("\n");
}
