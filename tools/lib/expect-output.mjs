// Vacuous `--expect-output` patterns (#280): a pattern that also matches a line the command prints
// whatever it measured (a table header, its usage text) passes with wrong numbers too. Two parts of
// an output carry no result and can be told apart without running the command again:
// - a table header: a line that splits on `,` or on tabs into at least three fields, none of them
//   starting with a digit, followed by a line with as many fields of which one does (a number, a
//   date); a digit inside a name (`lead_time_p90_hours`) keeps a line a header;
// - usage text: a line starting with `usage:` (any case) and the indented lines after it.
// `tools/evidence.mjs run` prints a warning per finding and never refuses: neither rule is free of
// honest exceptions. Both are off for a proof that expects a non-zero exit, whose exit code already
// tells a rejection from a pass. `rerun` and the gate do not apply them. Pure.
import { stripVTControlCharacters } from "node:util";
import { outputMatches } from "./evidence-bundle.mjs";

const SEPARATORS = [",", "\t"];
const MIN_FIELDS = 3;
/** A field that starts like a number or a date: `25.3`, `-1`, `.5`, `2026-11-01`. */
const NUMERIC = /^\s*[-+]?\.?\d/;
const USAGE_START = /^usage:/i;
const INDENTED = /^\s+\S/;
const FIX = "anchor the pattern on the measured value, for example lead_time_hours=25\\.3";

function isNumeric(field) {
  return NUMERIC.test(field);
}

/** Whether `line` is a table header: ≥3 fields, none numeric, and `next` a row of as many. */
function isHeader(line, next) {
  if (next === undefined) return false;
  return SEPARATORS.some((sep) => {
    const head = line.split(sep);
    const row = next.split(sep);
    if (head.length < MIN_FIELDS || row.length !== head.length) return false;
    return !head.some(isNumeric) && row.some(isNumeric);
  });
}

/** The usage block starting at `lines[i]`: that line and the indented lines right after it. */
function usageBlock(lines, i) {
  let end = i + 1;
  while (end < lines.length && INDENTED.test(lines[end] ?? "")) end++;
  return lines.slice(i, end).join("\n");
}

/**
 * The parts of `output` (ANSI stripped) that carry no result and that `pattern` matches on their
 * own (`outputMatches`, as the verdict does): `[{ kind: "header", line, text } | { kind: "usage",
 * line }]`, `line` 1-based. Empty when `expectExit` is not 0 or `pattern` does not match `output`.
 */
export function vacuousMatches(pattern, output, expectExit) {
  if (expectExit !== 0 || !outputMatches(pattern, output)) return [];
  const lines = stripVTControlCharacters(output).split(/\r?\n/);
  const findings = [];
  for (const [i, line] of lines.entries()) {
    if (isHeader(line, lines[i + 1]) && outputMatches(pattern, line)) {
      findings.push({ kind: "header", line: i + 1, text: line });
    } else if (USAGE_START.test(line) && outputMatches(pattern, usageBlock(lines, i))) {
      findings.push({ kind: "usage", line: i + 1 });
    }
  }
  return findings;
}

/** One `warning:` line per finding of run `id` with `pattern`: what it matches and the fix. */
export function vacuousWarnings(id, pattern, findings) {
  return findings.map((f) => {
    const what =
      f.kind === "header"
        ? `the table header at line ${String(f.line)} (${f.text})`
        : `the usage text at line ${String(f.line)}`;
    return `warning: ${id}: /${pattern}/ also matches ${what}, which the command prints whatever it measured; ${FIX}`;
  });
}
