// CLI of the weekly job `mutation` (.github/workflows/mutation.yml):
//   node tools/ci/mutation-score.mjs <report.json>
// Prints the job summary of a StrykerJS run (docs/architecture/metrics-mutation.md) from its JSON
// report: the score with the counts it rests on, and the files with the most undetected mutants.
// The score is Stryker's own: detected (killed or timed out) over detected plus undetected
// (survived or without coverage). No floor: a low score exits 0. Exit 1 with one line for a report
// that is no measurement: not JSON, of another schema, unfinished, or without a mutant that counts.
import { readFileSync } from "node:fs";

const USAGE = "usage: node tools/ci/mutation-score.mjs <report.json>";
/** The version of the mutation-testing-elements report schema StrykerJS 10 writes. */
export const SCHEMA = "1.0";
const DETECTED = ["Killed", "Timeout"];
const UNDETECTED = ["Survived", "NoCoverage"];
/** Left out of the score: static mutants (`ignoreStatic`) and mutants that broke the run. */
const LEFT_OUT = ["Ignored", "RuntimeError", "CompileError"];
const STATUSES = [...DETECTED, ...UNDETECTED, ...LEFT_OUT];
const WORST_FILES = 10;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** How many of `mutants` have each status; throws on a status the score has no place for. */
function tally(mutants, file) {
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  for (const { status } of mutants) {
    if (!STATUSES.includes(status)) {
      throw new Error(`${file}: a mutant has the status ${JSON.stringify(status)}`);
    }
    counts[status] += 1;
  }
  return counts;
}

const sum = (counts, statuses) => statuses.reduce((total, status) => total + counts[status], 0);
const percent = (part, whole) => `${((100 * part) / whole).toFixed(1)} %`;

/** The counts of each file of the parsed `report`; throws when it is not a finished run's. */
function fileCounts(report) {
  if (!isObject(report) || report.schemaVersion !== SCHEMA || !isObject(report.files)) {
    throw new Error(`not a mutation report of schema ${SCHEMA}`);
  }
  return Object.entries(report.files).map(([file, entry]) => {
    if (!Array.isArray(entry?.mutants)) throw new Error(`${file}: no list of mutants`);
    return { file, counts: tally(entry.mutants, file) };
  });
}

/** The job summary, as Markdown lines, of the report `text`; throws when it is no measurement. */
export function scoreSummary(text) {
  const files = fileCounts(JSON.parse(text));
  const all = Object.fromEntries(
    STATUSES.map((status) => [
      status,
      files.reduce((total, { counts }) => total + counts[status], 0),
    ]),
  );
  const [detected, undetected] = [sum(all, DETECTED), sum(all, UNDETECTED)];
  const counted = detected + undetected;
  if (counted === 0) throw new Error("the report holds no mutant that counts");
  const worst = files
    .map(({ file, counts }) => ({ file, counts, open: sum(counts, UNDETECTED) }))
    .filter(({ open }) => open > 0)
    .sort((a, b) => b.open - a.open || (a.file < b.file ? -1 : 1))
    .slice(0, WORST_FILES);
  return [
    `mutation score ${percent(detected, counted)}: ${detected} of ${counted} mutants in ${files.length} files detected`,
    "",
    `${all.Killed} killed, ${all.Timeout} timed out, ${all.Survived} survived, ${all.NoCoverage} without coverage. ` +
      `Not counted: ${all.Ignored} static, ${all.RuntimeError + all.CompileError} with an error.`,
    ...(worst.length === 0 ? [] : ["", "| File | Undetected | Score |", "| --- | --- | --- |"]),
    ...worst.map(({ file, counts, open }) => {
      const found = sum(counts, DETECTED);
      return `| \`${file}\` | ${open} | ${percent(found, found + open)} |`;
    }),
  ];
}

/** The CLI over `args`: `{ code, lines }`. */
export function main(args) {
  if (args.length !== 1) return { code: 1, lines: [USAGE] };
  try {
    return { code: 0, lines: scoreSummary(readFileSync(args[0], "utf8")) };
  } catch (error) {
    return { code: 1, lines: [`mutation score: ${error.message}`] };
  }
}

if (import.meta.main) {
  const { code, lines } = main(process.argv.slice(2));
  (code === 0 ? console.log : console.error)(lines.join("\n"));
  process.exitCode = code;
}
