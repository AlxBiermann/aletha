import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  RatchetInputError,
  compareCounts,
  countViolations,
  isRepoPath,
  parseEslintResults,
  serializeBaseline,
} from "@trellis/core";
import type { CountChange, RuleLessMessage, ViolationCounts } from "@trellis/core";
import { compareWithBase } from "./base.ts";
import { RatchetFailure, errorText, parseBaselineText } from "./failure.ts";
import { indexMessages, located, messageLines } from "./messages.ts";
import type { MessageIndex } from "./messages.ts";

const FIX_GROWN = "fix: fix the new violation at its cause; the baseline only shrinks";
const FIX_RULE_LESS =
  "fix: a message without a rule id comes from ESLint itself: fix the syntax error, remove the " +
  "unused disable directive, or stop passing ignored files";

/**
 * `filePath` (absolute, or relative to `root`) as a repo-relative POSIX path, or `null` when it is
 * `root` itself or lies outside it. ESLint writes `filePath`s under `process.cwd()`, which has its
 * symlinks resolved; `root` must be that same directory.
 */
function toRepoPath(filePath: string, root: string): string | null {
  const rel = relative(root, resolve(root, filePath));
  const posix = sep === "/" ? rel : rel.split(sep).join("/");
  return isAbsolute(rel) || !isRepoPath(posix) ? null : posix;
}

interface Linted {
  readonly files: number;
  readonly counts: ViolationCounts;
  readonly ruleLess: readonly RuleLessMessage[];
  readonly messages: MessageIndex;
}

/** Counts the violations in the `eslint -f json` output at `path`, file paths relative to the cwd. */
function readLinted(path: string): Linted {
  const header = `eslint json invalid: ${path}`;
  let results;
  try {
    results = parseEslintResults(JSON.parse(readFileSync(path, "utf8")) as unknown);
  } catch (error) {
    const issues = error instanceof RatchetInputError ? error.issues : [errorText(error)];
    throw new RatchetFailure([header, ...issues.map((line) => `  ${line}`)]);
  }
  const root = process.cwd();
  const outside: string[] = [];
  const files = results.map(({ filePath, messages }) => {
    const file = toRepoPath(filePath, root);
    if (file === null) outside.push(`  ${JSON.stringify(filePath)}`);
    return { file: file ?? filePath, messages };
  });
  if (outside.length > 0) {
    throw new RatchetFailure([
      `${header}: file(s) outside the working directory; run trellis from the directory ESLint ran in`,
      ...outside,
    ]);
  }
  return {
    files: new Set(files.map(({ file }) => file)).size,
    ...countViolations(files),
    messages: indexMessages(files),
  };
}

/** Reads and validates the baseline at `path`; returns its text and counts. */
function readBaseline(path: string): { text: string; counts: ViolationCounts } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new RatchetFailure([
        `ratchet: no baseline at ${path}; create it with \`trellis ratchet update --init --eslint-json <file>\``,
      ]);
    }
    throw new RatchetFailure([`baseline invalid: ${path}`, `  ${errorText(error)}`]);
  }
  return { text, counts: parseBaselineText(text, `baseline invalid: ${path}`) };
}

function total(counts: ViolationCounts): number {
  let sum = 0;
  for (const rules of counts.values()) for (const count of rules.values()) sum += count;
  return sum;
}

/**
 * The offender lines, each grown one followed by its ESLint messages, a summary naming `verdict`,
 * and the fix lines for what was found.
 */
function offenderReport(
  grown: readonly CountChange[],
  { ruleLess, messages }: Pick<Linted, "ruleLess" | "messages">,
  verdict: string,
): string[] {
  return [
    ...ruleLess.map(
      ({ file, line, column, message }) => `${located(file, line, column)} no rule id: ${message}`,
    ),
    ...grown.flatMap((change) => [
      `${change.file}: ${change.rule} ${String(change.current)} > ${String(change.allowed)} allowed`,
      ...messageLines(change, messages),
    ]),
    `${verdict}: ${String(grown.length)} count(s) above the baseline, ${String(ruleLess.length)} message(s) without a rule id`,
    ...(grown.length > 0 ? [FIX_GROWN] : []),
    ...(ruleLess.length > 0 ? [FIX_RULE_LESS] : []),
  ];
}

/**
 * `compareWithBase`, or `null` without a base. A refusal from it (unknown ref, invalid base file)
 * keeps the `counted` report in front, so neither report is lost.
 */
function compareBase(
  base: string | undefined,
  baselinePath: string,
  counts: ViolationCounts,
  counted: readonly string[],
) {
  if (base === undefined) return null;
  try {
    return compareWithBase(baselinePath, counts, base);
  } catch (error) {
    if (error instanceof RatchetFailure) throw new RatchetFailure([...counted, ...error.lines]);
    throw error;
  }
}

/** With `base`, the baseline is also compared with the same file at that ref (`compareWithBase`). */
function check(eslintJson: string, baselinePath: string, base: string | undefined): void {
  const linted = readLinted(eslintJson);
  const baseline = readBaseline(baselinePath);
  const { grown, shrunk } = compareCounts(linted.counts, baseline.counts);
  const failed = grown.length > 0 || linted.ruleLess.length > 0;
  const counted = failed ? offenderReport(grown, linted, "ratchet check failed") : [];
  const based = compareBase(base, baselinePath, baseline.counts, counted);
  if (failed || based?.failed === true) {
    throw new RatchetFailure([...counted, ...(based?.failed === true ? based.lines : [])]);
  }
  const below =
    shrunk.length === 0
      ? ""
      : `; ${String(shrunk.length)} count(s) below it, run \`trellis ratchet update\` to lower it`;
  console.log(
    `ratchet ok: ${String(linted.files)} file(s) linted, ${String(total(linted.counts))} violation(s) within the baseline ${baselinePath}${below}`,
  );
  for (const line of based?.lines ?? []) console.log(line);
}

function update(eslintJson: string, baselinePath: string): void {
  const linted = readLinted(eslintJson);
  const baseline = readBaseline(baselinePath);
  const { grown, shrunk } = compareCounts(linted.counts, baseline.counts);
  if (grown.length > 0 || linted.ruleLess.length > 0) {
    throw new RatchetFailure([
      ...offenderReport(grown, linted, "ratchet update refused"),
      `ratchet update: nothing written to ${baselinePath}`,
    ]);
  }
  const text = serializeBaseline(linted.counts);
  if (text === baseline.text) {
    console.log(`ratchet update: ${baselinePath} unchanged`);
    return;
  }
  // Through a temp file and a rename, so no reader sees half a baseline.
  const temp = `${baselinePath}.${String(process.pid)}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, baselinePath);
  } finally {
    rmSync(temp, { force: true });
  }
  for (const { file, rule, current, allowed } of shrunk) {
    console.log(`lowered: ${file}: ${rule} ${String(allowed)} → ${String(current)}`);
  }
  console.log(
    `ratchet update: wrote ${baselinePath}, ${String(shrunk.length)} count(s) lowered, ${String(total(linted.counts))} violation(s) remain`,
  );
}

function init(eslintJson: string, baselinePath: string): void {
  const exists = `ratchet update --init: ${baselinePath} exists; run \`trellis ratchet update\` to lower it`;
  if (existsSync(baselinePath)) throw new RatchetFailure([exists]);
  const linted = readLinted(eslintJson);
  if (linted.ruleLess.length > 0) {
    throw new RatchetFailure([
      ...offenderReport([], linted, "ratchet update --init refused"),
      `ratchet update --init: nothing written to ${baselinePath}`,
    ]);
  }
  mkdirSync(dirname(resolve(baselinePath)), { recursive: true });
  try {
    writeFileSync(baselinePath, serializeBaseline(linted.counts), { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new RatchetFailure([exists]);
    throw error;
  }
  console.log(
    `ratchet update --init: wrote ${baselinePath}, ${String(total(linted.counts))} violation(s) in ${String(linted.counts.size)} file(s)`,
  );
}

/** Runs one ratchet action; prints a refusal to stderr and returns the exit code. */
export function runRatchet(
  action: "check" | "update" | "init",
  eslintJson: string,
  baselinePath: string,
  base?: string,
): number {
  try {
    if (action === "check") check(eslintJson, baselinePath, base);
    else if (action === "update") update(eslintJson, baselinePath);
    else init(eslintJson, baselinePath);
    return 0;
  } catch (error) {
    if (error instanceof RatchetFailure) {
      for (const line of error.lines) console.error(line);
      return 1;
    }
    console.error(`ratchet: ${errorText(error)}`);
    return 1;
  }
}
