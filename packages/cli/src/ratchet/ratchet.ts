import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  admitNewRules,
  clearedRules,
  compareCounts,
  knownRules,
  serializeBaseline,
} from "@aletha/core";
import type {
  AdmittedRule,
  Baseline,
  CountChange,
  LintReport,
  ValueChange,
  ViolationCounts,
} from "@aletha/core";
import { baseAdmission, refuseAdmitIfChanged } from "./admit-if-changed.ts";
import { judgeGrown, readAdded, refuseAdmitFrom, updateAdmitted } from "./admit.ts";
import type { UpdateAdmitted } from "./admit.ts";
import { compareWithBase } from "./base.ts";
import { RatchetFailure, errorText, newRuleNote, parseBaselineText } from "./failure.ts";
import { inputNames, readLinted, toRepoPath } from "./inputs.ts";
import type { Linted, RatchetInputs } from "./inputs.ts";
import { located, messageLines } from "./messages.ts";
import { checkReviewed, refuseReviewedUsage } from "./reviewed-upgrade.ts";
import { FIX_VALUE, schemaNotice, sizeChanges, valueLines } from "./values.ts";
import type { Offenders } from "./values.ts";

const FIX_GROWN = "fix: fix the new violation at its cause; the baseline only shrinks";
const ADMIT_HOW = "enters it only with `aletha ratchet update --admit-new-rules`";

/**
 * One run of `aletha ratchet`: its inputs and baseline, the base ref of `check`,
 * `--admit-new-rules`, `--admit-new-rules-if-changed`, `--admit-from`, and `--measure` of `update`.
 */
export interface RatchetRun extends RatchetInputs {
  readonly baseline: string;
  readonly base?: string | undefined;
  readonly admit: boolean;
  /** `--admit-from`: the ESLint JSON report of the same tree linted with the previous config. */
  readonly admitFrom?: string | undefined;
  /** `check --base --admit-new-rules-if-changed`: admit new rules only when one of these changed. */
  readonly admitIfChanged?: readonly string[] | undefined;
  readonly reviewedUpgrade?: string | undefined;
  readonly measure: boolean;
  /** `check --files`: judge only these files, each against its own baseline entries. */
  readonly files?: readonly string[] | undefined;
}

/** Reads and validates the baseline at `path`; returns it with its text. */
function readBaseline(path: string): Baseline & { readonly text: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new RatchetFailure([
        `ratchet: no baseline at ${path}; create it with \`aletha ratchet update --init --eslint-json <file>\``,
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
 * The offender lines, each grown count followed by its ESLint messages, then the measured values
 * above the baseline (`valueLines`), a summary naming `verdict`, and the fix lines for what was
 * found.
 */
function offenderReport(
  offenders: Offenders,
  { ruleLess, ruleLessFixes, messages }: Pick<Linted, "ruleLess" | "ruleLessFixes" | "messages">,
  verdict: string,
): string[] {
  const { counts, values } = offenders;
  const sizes =
    values.length === 0 ? "" : `, ${String(values.length)} measured value(s) above the baseline`;
  return [
    ...ruleLess.map(
      ({ file, line, column, message }) => `${located(file, line, column)} no rule id: ${message}`,
    ),
    ...counts.flatMap((change) => [
      `${change.file}: ${change.rule} ${String(change.current)} > ${String(change.allowed)} allowed`,
      ...messageLines(change, messages),
    ]),
    ...valueLines(offenders, messages),
    `${verdict}: ${String(counts.length)} count(s) above the baseline, ${String(ruleLess.length)} message(s) without a rule id${sizes}`,
    ...(counts.length > 0 ? [FIX_GROWN] : []),
    ...(values.length > 0 ? [FIX_VALUE] : []),
    ...(ruleLess.length > 0 ? ruleLessFixes : []),
  ];
}

/**
 * The report of `check` on what is above the baseline, with the line naming `--admit-new-rules`
 * for a count of a rule the baseline does not know; no lines when nothing is above it and every
 * message has a rule id.
 */
function countedReport(linted: Linted, baseline: Baseline, offenders: Offenders): string[] {
  const found = offenders.counts.length + offenders.values.length + linted.ruleLess.length;
  if (found === 0) return [];
  const split = admitNewRules(offenders.counts, knownRules(baseline));
  const unknown = split.admitted.map(({ rule }) => rule);
  return [
    ...offenderReport(offenders, linted, "ratchet check failed"),
    ...newRuleNote(unknown, "the baseline", ADMIT_HOW),
  ];
}

/**
 * `compareWithBase` after the lines of `baseAdmission`, or `null` without a base. A refusal from
 * either (unknown ref, invalid base file, git failure) keeps the `counted` report in front, so
 * neither report is lost.
 */
function compareBase(
  run: RatchetRun,
  branch: Baseline & { readonly text: string },
  counted: readonly string[],
  { linted, added }: { linted: Linted; added: LintReport | null },
) {
  if (run.base === undefined) return null;
  try {
    if (run.reviewedUpgrade !== undefined)
      return checkReviewed(run, branch, linted, run.reviewedUpgrade);
    const base = { ref: run.base };
    const { admission, lines } = baseAdmission(run, base, added);
    const report = compareWithBase(run.baseline, branch, base, admission);
    return { failed: report.failed, reviewed: false, lines: [...lines, ...report.lines] };
  } catch (error) {
    if (error instanceof RatchetFailure) throw new RatchetFailure([...counted, ...error.lines]);
    throw error;
  }
}

/** `map` with only the entries of `files`. */
function onlyFiles<T>(map: ReadonlyMap<string, T>, files: ReadonlySet<string>): Map<string, T> {
  return new Map([...map].filter(([file]) => files.has(file)));
}

/** A failed filesystem lookup leaves the parent as the next candidate. */
function probeRealPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    if ("syscall" in error || error.code === "ERR_ACCESS_DENIED") return null;
    if (error.code === "ERR_INVALID_ARG_VALUE" && path.includes("\0")) return null;
    throw error;
  }
}

/**
 * `path` resolved against `root` with the symlinks of its nearest existing ancestor resolved, so
 * an absolute path through a link (macOS's `/var`) meets the resolved working directory, also for
 * a file that is not on disk.
 */
function realPath(path: string, root: string): string {
  const absolute = resolve(root, path);
  let existing = absolute;
  const rest: string[] = [];
  for (;;) {
    const real = probeRealPath(existing);
    if (real !== null) return join(real, ...rest);
    const parent = dirname(existing);
    if (parent === existing) return absolute;
    rest.unshift(basename(existing));
    existing = parent;
  }
}

/** The `--files` paths as repo-relative paths; refuses one that is no file path inside the working directory. */
function listedFiles(paths: readonly string[]): ReadonlySet<string> {
  const root = process.cwd();
  const files = new Set<string>();
  const outside: string[] = [];
  for (const path of paths) {
    const file = toRepoPath(realPath(path, root), root);
    if (file === null) outside.push(`  ${JSON.stringify(path)}`);
    else files.add(file);
  }
  if (outside.length > 0) {
    throw new RatchetFailure([
      "ratchet check: --files: path(s) not inside the working directory; run aletha from the directory ESLint ran in",
      ...outside,
    ]);
  }
  return files;
}

/**
 * Refuses listed files ESLint did not report: a typo, a directory or a file the run left out
 * would otherwise pass as clean.
 */
function refuseUnlinted(files: ReadonlySet<string>, linted: Linted): void {
  const unlinted = [...files].filter((file) => !linted.names.has(file));
  if (unlinted.length === 0) return;
  throw new RatchetFailure([
    "ratchet check: --files: not among the files ESLint linted (a typo, a directory, or a file the ESLint run left out); lint each listed file",
    ...unlinted.map((file) => `  ${JSON.stringify(file)}`),
  ]);
}

/**
 * `check --files`: the listed files' counts against their own baseline entries (a file the
 * baseline does not list is allowed 0 of each rule) and their measured values against their own
 * recorded ones; results of other files are ignored. Reports only what is above the baseline: no
 * base, no count below it. Every listed file must be among the linted ones.
 */
function checkFiles(run: RatchetRun, paths: readonly string[]): void {
  const files = listedFiles(paths);
  const linted = readLinted(run);
  refuseUnlinted(files, linted);
  const baseline = readBaseline(run.baseline);
  const { grown } = compareCounts(
    onlyFiles(linted.counts, files),
    onlyFiles(baseline.counts, files),
  );
  const allowed = baseline.values === null ? null : onlyFiles(baseline.values, files);
  const sized = sizeChanges(onlyFiles(linted.values, files), allowed);
  const scoped = { ...linted, ruleLess: linted.ruleLess.filter(({ file }) => files.has(file)) };
  const counted = countedReport(scoped, baseline, { counts: grown, values: sized.grown });
  if (counted.length > 0) throw new RatchetFailure(counted);
  if (baseline.values === null) console.log(schemaNotice(run.baseline));
  console.log(`ratchet check ok: ${String(files.size)} file(s) at or below the baseline`);
}

function checkSummary(linted: Linted, baseline: string, slack: number): string {
  const below =
    slack === 0
      ? ""
      : `; ${String(slack)} count(s) below it, run \`aletha ratchet update\` to lower it`;
  return `ratchet ok: ${String(linted.files)} file(s) linted, ${String(total(linted.counts))} violation(s) within the baseline ${baseline}${below}`;
}

/**
 * Fails on a count above the baseline, on a measured value above its recorded one (schema 2), and
 * on a message without a rule id. With `base`, the baseline is also compared with the same file at
 * that ref (`compareWithBase`); `admit` lets counts of rules the base does not know pass there,
 * `admitFrom` what the config change adds. A schema 1 baseline is judged by counts, with a notice
 * before the `ratchet ok:` line.
 */
function check(run: RatchetRun): void {
  const linted = readLinted(run);
  const added = readAdded(run.admitFrom, linted);
  const baseline = readBaseline(run.baseline);
  const { grown, shrunk } = compareCounts(linted.counts, baseline.counts);
  const sized = sizeChanges(linted.values, baseline.values);
  const counted = countedReport(linted, baseline, { counts: grown, values: sized.grown });
  const based = compareBase(run, baseline, counted, { linted, added });
  if (based?.failed === true) throw new RatchetFailure([...counted, ...based.lines]);
  if (counted.length > 0) throw new RatchetFailure(counted);
  if (baseline.values === null) console.log(schemaNotice(run.baseline));
  const slack = based?.reviewed === true ? 0 : shrunk.length + sized.shrunk.length;
  console.log(checkSummary(linted, run.baseline, slack));
  for (const line of based?.lines ?? []) console.log(line);
}

/**
 * The rules `update` admits, or a refusal: a grown count of a rule the baseline knows (of any rule
 * without `admit`; with `admitFrom` the counts the config change does not add), a measured value
 * above its recorded one, a message without a rule id, or `admit` with no new rule. So admitting
 * never raises a known rule's count and a second admission of the same counts writes nothing.
 */
function admissible(
  run: RatchetRun,
  linted: Linted,
  baseline: Baseline,
  { counts: grown, values }: Offenders,
): readonly AdmittedRule[] {
  const { baseline: path, admit } = run;
  const split = admitNewRules(grown, knownRules(baseline));
  const refused = admit ? split.refused : grown;
  if (refused.length + values.length + linted.ruleLess.length > 0) {
    const silent = admit || run.admitFrom !== undefined;
    const unadmitted = silent ? [] : split.admitted.map(({ rule }) => rule);
    throw new RatchetFailure([
      ...offenderReport({ counts: refused, values }, linted, "ratchet update refused"),
      ...newRuleNote(unadmitted, "the baseline", ADMIT_HOW),
      `ratchet update: nothing written to ${path}`,
    ]);
  }
  if (!admit) return [];
  if (split.admitted.length === 0) {
    throw new RatchetFailure([
      `ratchet update --admit-new-rules: no new rule: every rule in ${inputNames(run)} is known to ${path}; nothing written (\`aletha ratchet update\` lowers counts)`,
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

/** What `update` wrote: the lowered counts and values, and whether schema 1 became schema 2. */
interface Written {
  readonly counts: readonly CountChange[];
  readonly values: readonly ValueChange[];
  readonly converted: boolean;
}

/** The lines of a written update: each lowered count and value, each admission, the summary. */
function reportUpdate(
  run: RatchetRun,
  linted: Linted,
  lowered: Written,
  admitted: UpdateAdmitted,
): void {
  for (const { file, rule, current, allowed } of lowered.counts) {
    console.log(`lowered: ${file}: ${rule} ${String(allowed)} → ${String(current)}`);
  }
  for (const { file, rule, current, allowed } of lowered.values) {
    console.log(`lowered: ${file}: ${rule} value ${String(allowed)} → ${String(current)}`);
  }
  for (const line of admitted.lines) console.log(line);
  let measured = 0;
  for (const rules of linted.values.values())
    for (const list of rules.values()) measured += list.length;
  const parts = [
    `${String(lowered.counts.length)} count(s) lowered`,
    ...(lowered.values.length > 0
      ? [`${String(lowered.values.length)} measured value(s) lowered`]
      : []),
    ...admitted.parts,
    ...(lowered.converted ? [`${String(measured)} measured value(s) written (schema 2)`] : []),
    `${String(total(linted.counts))} violation(s) remain`,
  ];
  console.log(`ratchet update: wrote ${run.baseline}, ${parts.join(", ")}`);
}

/**
 * Writes the current counts when none grew (with `admit`, also those of rules the baseline does
 * not know; with `admitFrom`, also what the config change adds). A rule whose last count went to
 * zero stays known under `cleared`. A schema 2 baseline also gets the current measured values and
 * refuses a grown one; a schema 1 baseline stays schema 1 unless `measure` asks for the values.
 * On a schema 2 baseline `measure` changes nothing: the run says so and goes on as a plain update.
 */
function update(run: RatchetRun): void {
  const linted = readLinted(run);
  const added = readAdded(run.admitFrom, linted);
  const baseline = readBaseline(run.baseline);
  const { grown, shrunk } = compareCounts(linted.counts, baseline.counts);
  const judged = judgeGrown(added, grown, linted.values, baseline.values);
  const admitted = admissible(run, linted, baseline, judged);
  const converted = run.measure && baseline.values === null;
  if (run.measure && !converted) {
    console.log(
      `ratchet update --measure: ${run.baseline} already holds measured values (schema 2); \`aletha ratchet update\` lowers them`,
    );
  }
  const values = converted || baseline.values !== null ? linted.values : null;
  const text = serializeBaseline(linted.counts, clearedRules(baseline, linted.counts), values);
  if (text === baseline.text) {
    console.log(`ratchet update: ${run.baseline} unchanged`);
    return;
  }
  writeBaseline(run.baseline, text);
  const report = updateAdmitted(run, admitted, judged.admitted);
  reportUpdate(run, linted, { counts: shrunk, values: judged.shrunk, converted }, report);
}

function init(run: RatchetRun): void {
  const baselinePath = run.baseline;
  const exists = `ratchet update --init: ${baselinePath} exists; run \`aletha ratchet update\` to lower it`;
  if (existsSync(baselinePath)) throw new RatchetFailure([exists]);
  const linted = readLinted(run);
  if (linted.ruleLess.length > 0) {
    throw new RatchetFailure([
      ...offenderReport({ counts: [], values: [] }, linted, "ratchet update --init refused"),
      `ratchet update --init: nothing written to ${baselinePath}`,
    ]);
  }
  mkdirSync(dirname(resolve(baselinePath)), { recursive: true });
  try {
    const text = serializeBaseline(linted.counts, new Set(), linted.values);
    writeFileSync(baselinePath, text, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new RatchetFailure([exists]);
    throw error;
  }
  console.log(
    `ratchet update --init: wrote ${baselinePath}, ${String(total(linted.counts))} violation(s) in ${String(linted.counts.size)} file(s)`,
  );
}

/**
 * Refuses a run without an input, a SARIF log named twice (it would count twice), and `--files`
 * next to `--base`, `--admit-new-rules` or `--sarif`: a SARIF log lists only files with results,
 * so a file the tool never analysed would pass as clean.
 */
function refuseInputs({ eslintJson, sarif, base, admit, files }: RatchetRun): void {
  if (eslintJson === undefined && sarif.length === 0) {
    throw new RatchetFailure([
      "ratchet: no input; give --eslint-json <file> (the output of `eslint -f json`), --sarif <file…> (SARIF 2.1.0 logs), or both",
    ]);
  }
  const resolved = sarif.map((path) => realPath(path, process.cwd()));
  const twice = sarif.find((_path, i) => resolved.indexOf(resolved[i] ?? "") !== i);
  if (twice !== undefined) {
    throw new RatchetFailure([`ratchet: --sarif names ${twice} twice; each log counts once`]);
  }
  if (files === undefined) return;
  const clash =
    base !== undefined
      ? "--base"
      : admit
        ? "--admit-new-rules"
        : sarif.length > 0
          ? "--sarif"
          : null;
  if (clash === null) return;
  const why =
    clash === "--sarif"
      ? "a SARIF log lists only the files with results, so a file the tool never analysed would pass as clean"
      : "--files judges the listed files against their own baseline entries";
  throw new RatchetFailure([`ratchet check: --files and ${clash} exclude each other; ${why}`]);
}

/**
 * Refuses what `refuseAdmitIfChanged`, `refuseInputs` and `refuseAdmitFrom` do, and
 * `--admit-new-rules` where it has no meaning: `check`
 * without a base, `--init`, and next to `--measure` (one run either admits rules or writes the
 * values).
 */
function refuseUsage(action: "check" | "update" | "init", run: RatchetRun): void {
  refuseAdmitIfChanged(run);
  if (run.reviewedUpgrade !== undefined) refuseReviewedUsage(run);
  refuseInputs(run);
  refuseAdmitFrom(action, run);
  const { base, admit, measure } = run;
  if (!admit) return;
  if (measure) {
    throw new RatchetFailure([
      "ratchet update: --measure and --admit-new-rules exclude each other; admit the new rules first, then write the measured values",
    ]);
  }
  if (action === "check" && base === undefined) {
    throw new RatchetFailure([
      "ratchet check: --admit-new-rules needs --base <ref>; check alone compares with the working baseline, which `aletha ratchet update --admit-new-rules` writes",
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
    if (action === "check" && run.files !== undefined) checkFiles(run, run.files);
    else if (action === "check") check(run);
    else if (action === "update") update(run);
    else init(run);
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
