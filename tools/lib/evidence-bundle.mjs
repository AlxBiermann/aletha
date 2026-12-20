// The only module that knows the evidence bundle layout: `.aletha/evidence/<N>/evidence.json`,
// one `P<n>.txt` transcript per run, the optional `review.json` of the `review-pr` skill
// (validated by `tools/review.mjs`), `criteria.json`, the proof criteria `ticket.mjs start`
// froze, and `summary.md`, the agent's summary for the owner (linted by `tools/ticket/summary.mjs`).
// Everything that reads a bundle goes through `readBundle`, the criteria through `readCriteria`,
// the summary through `readSummary`. `readBundle` also checks the two roots no key covers, as the
// product's does (#915, #955): `.aletha/evidence/` holds only ticket folders, `.delos/receipts/`
// only Delos receipts.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

const ID = /^P\d+$/;
const TRANSCRIPT_FILE = /^(P\d+)\.txt$/;
const SOURCE_HASH = /^[0-9a-fA-F]{64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Repo-relative POSIX path of the folder that holds every issue's bundle, with a trailing slash. */
export const EVIDENCE_ROOT = ".aletha/evidence/";

/** Repo-relative POSIX path of the folder Delos writes its receipts to, with a trailing slash. */
export const DELOS_RECEIPTS_ROOT = ".delos/receipts/";

/**
 * The one shape every entry directly under a root no key covers has, and how to say it: the rules
 * of the product's `unkeyedRootIssues` (`packages/core/src/evidence.ts`), whose lines Stage 0's
 * must equal byte for byte (pinned by `packages/cli/src/evidence/unkeyed-roots.test.ts`).
 */
const UNKEYED_ROOT_RULES = [
  {
    root: EVIDENCE_ROOT,
    kind: "directory",
    name: /^[1-9]\d*$/,
    holds: `${EVIDENCE_ROOT} holds only the ticket folders <N>/, each a directory`,
  },
  {
    root: DELOS_RECEIPTS_ROOT,
    kind: "file",
    name: /^[1-9]\d*(\.bundle)?\.json$/,
    holds: `${DELOS_RECEIPTS_ROOT} holds only the Delos receipts <N>.json and <N>.bundle.json, each a regular file`,
  },
];

/** File name of the review record inside a bundle folder. */
const REVIEW_FILE = "review.json";

/** File name of the frozen proof criteria inside a bundle folder. */
const CRITERIA_FILE = "criteria.json";

/** File name of the agent's summary for the owner inside a bundle folder. */
export const SUMMARY_FILE = "summary.md";

/** File name of the ticket sessions' token usage the stop hook appends to (#635). */
const USAGE_FILE = "usage.jsonl";

/** Gated stops and red pre-push runs. As with usage, only the product reads the lines. */
const ROUNDS_FILE = "rounds.jsonl";

/** Every file name a bundle folder may hold besides the `P<n>.txt` transcripts of its runs. */
const FOLDER_FILES = [
  "evidence.json",
  REVIEW_FILE,
  CRITERIA_FILE,
  SUMMARY_FILE,
  USAGE_FILE,
  ROUNDS_FILE,
];

/** Repo-relative POSIX path of an issue's bundle folder, with a trailing slash. */
export function bundleDir(issue) {
  return `${EVIDENCE_ROOT}${issue}/`;
}

/** Repo-relative POSIX path of the review record for an issue. */
export function reviewPath(issue) {
  return `${bundleDir(issue)}${REVIEW_FILE}`;
}

/** Repo-relative POSIX path of the frozen proof criteria for an issue. */
export function criteriaPath(issue) {
  return `${bundleDir(issue)}${CRITERIA_FILE}`;
}

/** Repo-relative POSIX path of the agent's summary for the owner. */
export function summaryPath(issue) {
  return `${bundleDir(issue)}${SUMMARY_FILE}`;
}

/** Repo-relative POSIX path of the token usage file in an issue's bundle folder. */
export function usagePath(issue) {
  return `${bundleDir(issue)}${USAGE_FILE}`;
}

/** Repo-relative POSIX path of the rounds file in an issue's bundle folder. */
export function roundsPath(issue) {
  return `${bundleDir(issue)}${ROUNDS_FILE}`;
}

/** Lowercase hex sha256 of a UTF-8 text: the `hash` of a criteria text. */
export function textHash(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Repo-relative POSIX path of the evidence bundle for an issue. */
export function bundlePath(issue) {
  return `${bundleDir(issue)}evidence.json`;
}

/** Repo-relative POSIX path of a run's transcript. */
export function transcriptPath(issue, id) {
  return `${bundleDir(issue)}${id}.txt`;
}

/** Whether `id` is a proof id (`P1`, `P12`). */
export function isProofId(id) {
  return typeof id === "string" && ID.test(id);
}

/** The compile error of an `expectOutput` pattern, or null when it is a valid regex. */
export function patternError(pattern) {
  if (typeof pattern !== "string" || pattern === "") return "must be a non-empty string";
  try {
    new RegExp(pattern, "m");
    return null;
  } catch (error) {
    return error.message;
  }
}

/** Whether the `expectOutput` regex (flag `m`) matches `output` with ANSI codes stripped. */
export function outputMatches(pattern, output) {
  return new RegExp(pattern, "m").test(stripVTControlCharacters(output));
}

/**
 * Why a run did not pass, or null when it did: the exit code must equal `expectExit` and, when
 * `expectOutput` is set, the regex must match `output` (`outputMatches`).
 */
export function runFailure(run, output) {
  if (run.exitCode !== run.expectExit) {
    return `exit ${run.exitCode}, expected ${run.expectExit}`;
  }
  if (run.expectOutput !== undefined && !outputMatches(run.expectOutput, output)) {
    return `output does not match /${run.expectOutput}/`;
  }
  return null;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A run's `id` error, or null: it must look like P1 and be new in `seen`, which it joins. */
function runIdError({ id }, { where, seen }) {
  if (!isProofId(id)) return `${where}: "id" ${JSON.stringify(id)} must look like P1`;
  if (seen.has(id)) return `${where}: duplicate id; each proof criterion has one run`;
  seen.add(id);
  return null;
}

function runStringError(key) {
  return (entry, { where }) =>
    isNonEmptyString(entry[key]) ? null : `${where}: "${key}" must be a non-empty string`;
}

function expectExitError({ expectExit }, { where }) {
  if (Number.isInteger(expectExit) && expectExit >= 0 && expectExit <= 255) return null;
  return `${where}: "expectExit" ${JSON.stringify(expectExit)} must be an integer 0-255`;
}

function exitCodeError({ exitCode }, { where }) {
  if (Number.isSafeInteger(exitCode)) return null;
  return `${where}: "exitCode" ${JSON.stringify(exitCode)} must be an integer`;
}

function transcriptError(entry, { where, issue }) {
  const expected = transcriptPath(issue, String(entry.id));
  if (entry.transcript === expected) return null;
  return `${where}: transcript ${JSON.stringify(entry.transcript)} must be ${JSON.stringify(expected)}`;
}

function expectOutputError({ expectOutput }, { where }) {
  const error = expectOutput === undefined ? null : patternError(expectOutput);
  return error ? `${where}: "expectOutput" is not a regular expression (${error})` : null;
}

/**
 * The checks of one run in the order its errors are reported: each gives an error, a list or null.
 */
const RUN_CHECKS = [
  runIdError,
  runStringError("claim"),
  runStringError("command"),
  expectExitError,
  exitCodeError,
  transcriptError,
  (entry, { where }) => hashErrors(entry, where),
  expectOutputError,
];

function validateRun(entry, i, issue, seen) {
  const file = bundlePath(issue);
  if (!isRecord(entry)) return [`${file}: runs[${i}] must be an object`];
  const where = `${file}: ${isProofId(entry.id) ? entry.id : `runs[${i}]`}`;
  const context = { where, issue, seen };
  return RUN_CHECKS.flatMap((check) => check(entry, context) ?? []);
}

/**
 * Errors of a run's hashes: `sourceHash` (whole tree) is required; `changeHash` (the `changeKey`
 * of `tools/lib/change-key.mjs`) is optional, because records from before #155 lack it, and the
 * gate reports a run without one as stale.
 */
function hashErrors(entry, where) {
  const errors = [];
  if (typeof entry.sourceHash !== "string" || !SOURCE_HASH.test(entry.sourceHash)) {
    errors.push(`${where}: "sourceHash" must be 64 hex characters`);
  }
  const { changeHash } = entry;
  if (changeHash !== undefined && (typeof changeHash !== "string" || !SHA256.test(changeHash))) {
    errors.push(`${where}: "changeHash" must be 64 lowercase hex characters`);
  }
  return errors;
}

/** Error strings for a parsed bundle of `issue`; empty when it is well-formed. Pure. */
export function validateBundle(bundle, issue) {
  const file = bundlePath(issue);
  if (typeof bundle !== "object" || bundle === null || Array.isArray(bundle)) {
    return [`${file}: must be a JSON object`];
  }
  const errors = [];
  if (bundle.schema !== 1) {
    errors.push(`${file}: "schema" is ${JSON.stringify(bundle.schema)}, expected 1`);
  }
  if (bundle.issue !== issue) {
    errors.push(`${file}: "issue" is ${JSON.stringify(bundle.issue)}, expected ${issue}`);
  }
  if (!Array.isArray(bundle.runs) || bundle.runs.length === 0) {
    errors.push(`${file}: "runs" must be a non-empty array; capture proofs with evidence.mjs run`);
    return errors;
  }
  const seen = new Set();
  bundle.runs.forEach((entry, i) => errors.push(...validateRun(entry, i, issue, seen)));
  return errors;
}

/** Whether a folder entry is allowed: a file named in `FOLDER_FILES`, or a transcript of `ids`. */
function allowedEntry({ name, isFile }, ids) {
  if (!isFile) return false;
  const transcript = TRANSCRIPT_FILE.exec(name);
  return FOLDER_FILES.includes(name) || (transcript !== null && ids.has(transcript[1]));
}

/**
 * Error strings for the folder of `issue`'s bundle, given its entries (`{ name, isFile }`): it holds
 * only `FOLDER_FILES` and the `P<n>.txt` transcripts of its runs, and every run's transcript. Pure.
 */
export function validateFolder(entries, bundle, issue) {
  const dir = bundleDir(issue);
  const runs = Array.isArray(bundle?.runs) ? bundle.runs : [];
  const ids = new Set(runs.map((r) => r?.id).filter(isProofId));
  const errors = [];
  const present = new Set();
  for (const entry of entries) {
    if (allowedEntry(entry, ids)) {
      present.add(entry.name);
      continue;
    }
    errors.push(
      `${dir}${entry.name}: unexpected ${entry.isFile ? "file" : "entry"}; a bundle folder holds only ${FOLDER_FILES.join(", ")} and the P<n>.txt transcripts of its runs`,
    );
  }
  for (const id of ids) {
    if (!present.has(`${id}.txt`)) {
      errors.push(
        `${bundlePath(issue)}: ${id}: transcript ${transcriptPath(issue, id)} is missing`,
      );
    }
  }
  return errors;
}

function validateChange(change, i, file) {
  const where = `${file}: changes[${i}]`;
  if (typeof change !== "object" || change === null || Array.isArray(change)) {
    return [`${where} must be an object`];
  }
  const errors = [];
  if (typeof change.at !== "string" || !DATE.test(change.at)) {
    errors.push(`${where}: "at" ${JSON.stringify(change.at)} must be a YYYY-MM-DD date`);
  }
  if (typeof change.hash !== "string" || !SHA256.test(change.hash)) {
    errors.push(`${where}: "hash" must be 64 lowercase hex characters`);
  }
  if (!isNonEmptyString(change.reason)) {
    errors.push(`${where}: "reason" must be a non-empty string`);
  }
  return errors;
}

/** The `criteria` text error, or null: non-empty, and the frozen `hash` is its sha256. */
function criteriaTextError({ criteria, hash }, { file }) {
  if (!isNonEmptyString(criteria)) {
    return `${file}: "criteria" must be the non-empty normalised criteria text`;
  }
  if (hash === textHash(criteria)) return null;
  return `${file}: "hash" is not the sha256 of "criteria"; the frozen record was edited`;
}

function frozenAtError({ frozenAt }, { file }) {
  if (typeof frozenAt === "string" && DATE.test(frozenAt)) return null;
  return `${file}: "frozenAt" ${JSON.stringify(frozenAt)} must be a YYYY-MM-DD date`;
}

function changesErrors({ changes }, { file }) {
  if (!Array.isArray(changes)) return `${file}: "changes" must be an array`;
  return changes.flatMap((change, i) => validateChange(change, i, file));
}

/** The checks of `criteria.json` in the order its errors are reported. */
const CRITERIA_CHECKS = [
  ({ schema }, { file }) =>
    schema === 1 ? null : `${file}: "schema" is ${JSON.stringify(schema)}, expected 1`,
  (record, { file, issue }) =>
    record.issue === issue
      ? null
      : `${file}: "issue" is ${JSON.stringify(record.issue)}, expected ${issue}`,
  criteriaTextError,
  frozenAtError,
  changesErrors,
];

/**
 * Error strings for a parsed `criteria.json` of `issue`; empty when it is well-formed: `schema` 1,
 * `issue`, a non-empty `criteria` text whose sha256 is `hash`, a `frozenAt` date, and `changes`,
 * each with a date `at`, a sha256 `hash` and a non-empty `reason`. Pure.
 */
export function validateCriteria(record, issue) {
  const file = criteriaPath(issue);
  if (!isRecord(record)) return [`${file}: must be a JSON object`];
  const context = { file, issue };
  return CRITERIA_CHECKS.flatMap((check) => check(record, context) ?? []);
}

/**
 * Reads and validates the frozen proof criteria of `issue` under `root`. Returns
 * `{ criteria, errors }`: `criteria` is the record, or null when the file is missing or invalid.
 */
export function readCriteria(root, issue) {
  const file = join(root, criteriaPath(issue));
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return { criteria: null, errors: [] };
    throw error;
  }
  if (!stat.isFile()) {
    return { criteria: null, errors: [`${criteriaPath(issue)}: must be a regular file`] };
  }
  let record;
  try {
    record = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { criteria: null, errors: [`${criteriaPath(issue)}: invalid JSON (${error.message})`] };
  }
  const errors = validateCriteria(record, issue);
  return errors.length === 0 ? { criteria: record, errors } : { criteria: null, errors };
}

/**
 * Reads the agent's summary of `issue` under `root` (linted by `tools/ticket/summary.mjs`).
 * Returns `{ text, errors }`: `text` is null when the file is missing or not a regular file.
 */
export function readSummary(root, issue) {
  const file = join(root, summaryPath(issue));
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return { text: null, errors: [] };
    throw error;
  }
  if (!stat.isFile()) {
    return { text: null, errors: [`${summaryPath(issue)}: must be a regular file`] };
  }
  return { text: readFileSync(file, "utf8"), errors: [] };
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** `path` as one shell word: as it is when it needs no quoting, else in single quotes. */
function shellWord(path) {
  return /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

/** The line refusing `path`, a `kind` entry that breaks `rule`, with the command that removes it. */
function strayLine(rule, path, kind) {
  const what = kind === "root" ? "no directory" : `unexpected ${kind === "other" ? "entry" : kind}`;
  const rm = kind === "directory" ? "rm -r" : "rm";
  return `${path}: ${what}; ${rule.holds}. Fix: remove it: ${rm} ${shellWord(path)}`;
}

/**
 * The entries (`{ name, kind }`) of the repo-relative folder `dir` (trailing slash) under `root`,
 * by name, each as `lstat` sees it: empty when `dir` is absent, null when it is there but no
 * directory (a symbolic link to one included). A symbolic link is `other`, never followed.
 */
function listing(root, dir) {
  const path = join(root, dir.slice(0, -1));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return [];
  if (!stat.isDirectory()) return null;
  return readdirSync(path, { withFileTypes: true })
    .map((e) => ({
      name: e.name,
      kind: e.isFile() ? "file" : e.isDirectory() ? "directory" : "other",
    }))
    .sort(byName);
}

/**
 * One error per entry under `root`'s unkeyed roots that breaks its rule, and one for a root that
 * is no directory: anything else there could change after review and proofs without staling them.
 */
function unkeyedRootErrors(root) {
  return UNKEYED_ROOT_RULES.flatMap((rule) => {
    const entries = listing(root, rule.root);
    if (entries === null) return [strayLine(rule, rule.root.slice(0, -1), "root")];
    return entries
      .filter((entry) => entry.kind !== rule.kind || !rule.name.test(entry.name))
      .map((entry) => strayLine(rule, `${rule.root}${entry.name}`, entry.kind));
  });
}

/**
 * Reads and validates the bundle of `issue` under `root`, after the roots no key covers
 * (`unkeyedRootErrors`): a stray entry there refuses every bundle, also a missing one.
 * Returns `{ bundle, errors }`: `bundle` is null when the file is missing or anything is wrong;
 * `errors` lists every problem with the roots, the file, its runs, and its folder.
 */
export function readBundle(root, issue) {
  const strays = unkeyedRootErrors(root);
  const file = join(root, bundlePath(issue));
  if (!existsSync(file)) return { bundle: null, errors: strays };
  let bundle;
  try {
    bundle = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    const errors = [...strays, `${bundlePath(issue)}: invalid JSON (${error.message})`];
    return { bundle: null, errors };
  }
  const entries = readdirSync(join(root, bundleDir(issue)), { withFileTypes: true })
    .map((e) => ({ name: e.name, isFile: e.isFile() }))
    .sort(byName);
  const errors = [
    ...strays,
    ...validateBundle(bundle, issue),
    ...validateFolder(entries, bundle, issue),
  ];
  return errors.length === 0 ? { bundle, errors } : { bundle: null, errors };
}
