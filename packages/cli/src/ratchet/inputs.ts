import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  RatchetInputError,
  countViolations,
  isRepoPath,
  measureViolations,
  parseEslintResults,
  parseSarifResults,
} from "@aletha/core";
import type { LintReport, MeasuredValues, RuleLessMessage, ViolationCounts } from "@aletha/core";
import { RatchetFailure, errorText } from "./failure.ts";
import { indexMessages } from "./messages.ts";
import type { MessageIndex } from "./messages.ts";
import { unreadableLines } from "./values.ts";

/** The reports one ratchet run reads: an ESLint JSON report, SARIF logs, or both. */
export interface RatchetInputs {
  readonly eslintJson?: string | undefined;
  readonly sarif: readonly string[];
}

/** What the inputs report, merged: counts and measured values per file and rule, and their messages. */
export interface Linted {
  readonly files: number;
  /** The repo-relative paths the inputs reported, with or without messages. */
  readonly names: ReadonlySet<string>;
  readonly counts: ViolationCounts;
  readonly values: MeasuredValues;
  readonly ruleLess: readonly RuleLessMessage[];
  /** The `fix:` lines for the messages without a rule id, one per kind of input that had one. */
  readonly ruleLessFixes: readonly string[];
  readonly messages: MessageIndex;
}

const FIX_ESLINT_RULE_LESS =
  "fix: a message without a rule id comes from ESLint itself: fix the syntax error, remove the " +
  "unused disable directive, or stop passing ignored files";
const FIX_SARIF_RULE_LESS =
  "fix: a SARIF result without a rule id: configure the tool to write ruleId on every result, or " +
  "fix the error it reports there";

/** A Windows drive-letter path (`C:/…`, `C:\…`), absolute wherever it is read. */
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/**
 * `filePath` (absolute, or relative to `root`) as a repo-relative POSIX path, or `null` when it is
 * `root` itself or lies outside it. ESLint writes `filePath`s under `process.cwd()`, which has its
 * symlinks resolved; `root` must be that same directory. A drive-letter path is outside on POSIX
 * too, where `resolve` would read it as a relative path into the repository.
 */
export function toRepoPath(filePath: string, root: string): string | null {
  if (sep === "/" && DRIVE_PATH.test(filePath)) return null;
  const rel = relative(root, resolve(root, filePath));
  const posix = sep === "/" ? rel : rel.split(sep).join("/");
  return isAbsolute(rel) || !isRepoPath(posix) ? null : posix;
}

/** One file's messages, as both readers return them. */
interface Reported {
  readonly filePath: string;
  readonly messages: readonly {
    readonly ruleId: string | null;
    readonly message: string;
    readonly line?: number | undefined;
    readonly column?: number | undefined;
  }[];
}

/** `path` parsed by `parse`, or a refusal under `header` with the parser's issues indented. */
function readReport(
  path: string,
  header: string,
  parse: (json: unknown) => readonly Reported[],
): readonly Reported[] {
  try {
    return parse(JSON.parse(readFileSync(path, "utf8")) as unknown);
  } catch (error) {
    const issues = error instanceof RatchetInputError ? error.issues : [errorText(error)];
    throw new RatchetFailure([header, ...issues.map((line) => `  ${line}`)]);
  }
}

/** One file's messages under its repo-relative path. */
interface InRepo {
  readonly file: string;
  readonly messages: Reported["messages"];
}

/** `reported` with repo-relative paths; refuses a file outside the working directory. */
function inRepo(reported: readonly Reported[], header: string, ranIn: string): InRepo[] {
  const root = process.cwd();
  const outside: string[] = [];
  const files = reported.map(({ filePath, messages }) => {
    const file = toRepoPath(filePath, root);
    if (file === null) outside.push(`  ${JSON.stringify(filePath)}`);
    return { file: file ?? filePath, messages };
  });
  if (outside.length > 0) {
    throw new RatchetFailure([
      `${header}: file(s) outside the working directory; run aletha from the directory ${ranIn} ran in`,
      ...outside,
    ]);
  }
  return files;
}

/** The files of the ESLint JSON report at `path`, repo-relative; a refusal names the report. */
function readEslintFiles(path: string): InRepo[] {
  const header = `eslint json invalid: ${path}`;
  return inRepo(readReport(path, header, parseEslintResults), header, "ESLint");
}

/**
 * The counts and measured values of the ESLint JSON report at `path`, refused as `--eslint-json`
 * is; messages without a rule id are not counted.
 */
export function readEslintReport(path: string): LintReport {
  const files = readEslintFiles(path);
  const { values, unreadable } = measureViolations(files);
  if (unreadable.length > 0) throw new RatchetFailure(unreadableLines(unreadable));
  return { counts: countViolations(files).counts, values };
}

/**
 * Reads every input and merges them: a file two inputs report adds up. ESLint's ids and SARIF's
 * `<tool>/<rule>` share one count map, so a SARIF tool must not be named like an ESLint plugin of
 * the repo. Reads the value of every message of a measured rule; one without a readable number is
 * a refusal.
 */
export function readLinted({ eslintJson, sarif }: RatchetInputs): Linted {
  const files: InRepo[] = [];
  const ruleLessFixes: string[] = [];
  const add = (read: readonly InRepo[], fix: string) => {
    files.push(...read);
    const ruleLess = read.some(({ messages }) => messages.some((m) => m.ruleId === null));
    if (ruleLess && !ruleLessFixes.includes(fix)) ruleLessFixes.push(fix);
  };
  if (eslintJson !== undefined) add(readEslintFiles(eslintJson), FIX_ESLINT_RULE_LESS);
  for (const path of sarif) {
    const header = `sarif invalid: ${path}`;
    add(
      inRepo(readReport(path, header, parseSarifResults), header, "the tool"),
      FIX_SARIF_RULE_LESS,
    );
  }
  const { values, unreadable } = measureViolations(files);
  if (unreadable.length > 0) throw new RatchetFailure(unreadableLines(unreadable));
  const names = new Set(files.map(({ file }) => file));
  return {
    files: names.size,
    names,
    ...countViolations(files),
    values,
    ruleLessFixes,
    messages: indexMessages(files),
  };
}

/** The inputs as `update --admit-new-rules` names them: each path, joined by commas. */
export function inputNames({ eslintJson, sarif }: RatchetInputs): string {
  return [...(eslintJson === undefined ? [] : [eslintJson]), ...sarif].join(", ");
}
