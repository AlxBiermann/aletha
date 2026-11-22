import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  RatchetInputError,
  admitNewRules,
  clearedRules,
  compareCounts,
  countViolations,
  isRepoPath,
  knownRules,
  parseEslintResults,
  serializeBaseline,
} from "@trellis/core";
import type {
  AdmittedRule,
  CountChange,
  KnownCounts,
  RuleLessMessage,
  ViolationCounts,
} from "@trellis/core";
import { compareWithBase } from "./base.ts";
import { RatchetFailure, errorText, newRuleNote, parseBaselineText } from "./failure.ts";
import { indexMessages, located, messageLines } from "./messages.ts";
import type { MessageIndex } from "./messages.ts";

const FIX_GROWN = "fix: fix the new violation at its cause; the baseline only shrinks";
const FIX_RULE_LESS =
  "fix: a message without a rule id comes from ESLint itself: fix the syntax error, remove the " +
  "unused disable directive, or stop passing ignored files";
const ADMIT_HOW = "enters it only with `trellis ratchet update --admit-new-rules`";

/** One run of `trellis ratchet`: its files, the base ref of `check`, and `--admit-new-rules`. */
export interface RatchetRun {
  readonly eslintJson: string;
  readonly baseline: string;
  readonly base?: string | undefined;
  readonly admit: boolean;
}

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

/** Reads and validates the baseline at `path`; returns its text, counts and cleared rules. */
function readBaseline(path: string): KnownCounts & { readonly text: string } {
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
  return { text, ...parseBaselineText(text, `baseline invalid: ${path}`) };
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
function compareBase(run: RatchetRun, branch: KnownCounts, counted: readonly string[]) {
  if (run.base === undefined) return null;
  try {
    return compareWithBase(run.baseline, branch, run.base, run.admit);
  } catch (error) {
    if (error instanceof RatchetFailure) throw new RatchetFailure([...counted, ...error.lines]);
    throw error;
  }
}

/**
 * With `base`, the baseline is also compared with the same file at that ref (`compareWithBase`);
 * `admit` lets counts of rules the base does not know pass there. A count of a rule the baseline
 * does not know adds the line naming `--admit-new-rules`.
 */
function check(run: RatchetRun): void {
  const linted = readLinted(run.eslintJson);
  const baseline = readBaseline(run.baseline);
  const { grown, shrunk } = compareCounts(linted.counts, baseline.counts);
  const failed = grown.length > 0 || linted.ruleLess.length > 0;
  const unknown = admitNewRules(grown, knownRules(baseline)).admitted.map(({ rule }) => rule);
  const counted = failed
    ? [
        ...offenderReport(grown, linted, "ratchet check failed"),
        ...newRuleNote(unknown, "the baseline", ADMIT_HOW),
      ]
    : [];
  const based = compareBase(run, baseline, counted);
  if (failed || based?.failed === true) {
    throw new RatchetFailure([...counted, ...(based?.failed === true ? based.lines : [])]);
  }
  const below =
    shrunk.length === 0
      ? ""
      : `; ${String(shrunk.length)} count(s) below it, run \`trellis ratchet update\` to lower it`;
  console.log(
    `ratchet ok: ${String(linted.files)} file(s) linted, ${String(total(linted.counts))} violation(s) within the baseline ${run.baseline}${below}`,
  );
  for (const line of based?.lines ?? []) console.log(line);
}

/**
 * The rules `update` admits, or a refusal: a grown count of a rule the baseline knows (of any rule
 * without `admit`), a message without a rule id, or `admit` with no new rule. So admitting never
 * raises a known rule's count and a second admission of the same counts writes nothing.
 */
function admissible(
  { eslintJson, baseline: path, admit }: RatchetRun,
  linted: Linted,
  baseline: KnownCounts,
  grown: readonly CountChange[],
): readonly AdmittedRule[] {
  const split = admitNewRules(grown, knownRules(baseline));
  const refused = admit ? split.refused : grown;
  if (refused.length > 0 || linted.ruleLess.length > 0) {
    const unadmitted = admit ? [] : split.admitted.map(({ rule }) => rule);
    throw new RatchetFailure([
      ...offenderReport(refused, linted, "ratchet update refused"),
      ...newRuleNote(unadmitted, "the baseline", ADMIT_HOW),
      `ratchet update: nothing written to ${path}`,
    ]);
  }
  if (!admit) return [];
  if (split.admitted.length === 0) {
    throw new RatchetFailure([
      `ratchet update --admit-new-rules: no new rule: every rule in ${eslintJson} is known to ${path}; nothing written (\`trellis ratchet update\` lowers counts)`,
    ]);
  }
  return split.admitted;
}

/** Writes `text` to `path` through a temp file and a rename, so no reader sees half a baseline. */
function writeBaseline(path: string, text: string): void {
  const temp = `${path}.${String(process.pid)}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Writes the current counts when none grew (with `admit`, also those of rules the baseline does
 * not know). A rule whose last count went to zero stays known under `cleared`.
 */
function update(run: RatchetRun): void {
  const linted = readLinted(run.eslintJson);
  const baseline = readBaseline(run.baseline);
  const { grown, shrunk } = compareCounts(linted.counts, baseline.counts);
  const admitted = admissible(run, linted, baseline, grown);
  const text = serializeBaseline(linted.counts, clearedRules(baseline, linted.counts));
  if (text === baseline.text) {
    console.log(`ratchet update: ${run.baseline} unchanged`);
    return;
  }
  writeBaseline(run.baseline, text);
  for (const { file, rule, current, allowed } of shrunk) {
    console.log(`lowered: ${file}: ${rule} ${String(allowed)} → ${String(current)}`);
  }
  for (const { rule, count, files } of admitted) {
    console.log(`admitted: ${rule} ${String(count)} count(s) in ${String(files)} file(s)`);
  }
  const admittedPart = run.admit ? `, ${String(admitted.length)} new rule(s) admitted` : "";
  console.log(
    `ratchet update: wrote ${run.baseline}, ${String(shrunk.length)} count(s) lowered${admittedPart}, ${String(total(linted.counts))} violation(s) remain`,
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

/** Refuses `--admit-new-rules` where it has no meaning: `check` without a base, and `--init`. */
function refuseUsage(action: "check" | "update" | "init", { base, admit }: RatchetRun): void {
  if (!admit) return;
  if (action === "check" && base === undefined) {
    throw new RatchetFailure([
      "ratchet check: --admit-new-rules needs --base <ref>; check alone compares with the working baseline, which `trellis ratchet update --admit-new-rules` writes",
    ]);
  }
  if (action === "init") {
    throw new RatchetFailure([
      "ratchet update: --init and --admit-new-rules exclude each other; --init records every rule's counts",
    ]);
  }
}

/** Runs one ratchet action; prints a refusal to stderr and returns the exit code. */
export function runRatchet(action: "check" | "update" | "init", run: RatchetRun): number {
  try {
    refuseUsage(action, run);
    if (action === "check") check(run);
    else if (action === "update") update(run);
    else init(run.eslintJson, run.baseline);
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
