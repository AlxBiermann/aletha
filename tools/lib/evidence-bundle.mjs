// The only module that knows the evidence bundle layout: `.aletha/evidence/<N>/evidence.json`,
// one `P<n>.txt` transcript per run, the optional `review.json` of the `review-pr` skill
// (validated by `tools/review.mjs`), `criteria.json`, the proof criteria `ticket.mjs start`
// froze, and `summary.md`, the agent's summary for the owner (linted by `tools/ticket/summary.mjs`).
// Everything that reads a bundle goes through `readBundle`, the criteria through `readCriteria`,
// the summary through `readSummary`.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { BASE_REF } from "./bundle.mjs";
import { ROOT, run } from "./sh.mjs";

const ID = /^P\d+$/;
const TRANSCRIPT_FILE = /^(P\d+)\.txt$/;
const SOURCE_HASH = /^[0-9a-fA-F]{64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Repo-relative POSIX path of the folder that holds every issue's bundle, with a trailing slash. */
export const EVIDENCE_ROOT = ".aletha/evidence/";

/** File name of the review record inside a bundle folder. */
const REVIEW_FILE = "review.json";

/** File name of the frozen proof criteria inside a bundle folder. */
export const CRITERIA_FILE = "criteria.json";

/** File name of the agent's summary for the owner inside a bundle folder. */
export const SUMMARY_FILE = "summary.md";

/** Every file name a bundle folder may hold besides the `P<n>.txt` transcripts of its runs. */
const FOLDER_FILES = ["evidence.json", REVIEW_FILE, CRITERIA_FILE, SUMMARY_FILE];

/**
 * This module's path. CI judges a PR with origin/main's copy of it, whose folder allowlist
 * rejects a file it does not name: a new bundle file is required only once that copy names it.
 */
const JUDGE_MODULE = "tools/lib/evidence-bundle.mjs";

/**
 * Text of this module on origin/main in the checkout at `root` (the judge CI uses), or null when
 * it cannot be read.
 */
export function judgeBundleSource(root = ROOT) {
  const shown = run("git", ["show", `${BASE_REF}:${JUDGE_MODULE}`], { cwd: root });
  return shown.code === 0 ? shown.stdout : null;
}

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

/** The number in a proof id, for ordering (`P2` before `P10`). */
export function proofNumber(id) {
  return Number(id.slice(1));
}

/** Runs ordered by the number in their id. */
export function sortRuns(runs) {
  return runs.toSorted((a, b) => proofNumber(a.id) - proofNumber(b.id));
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

function validateRun(entry, i, issue, seen) {
  const file = bundlePath(issue);
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return [`${file}: runs[${i}] must be an object`];
  }
  const errors = [];
  const where = `${file}: ${isProofId(entry.id) ? entry.id : `runs[${i}]`}`;
  if (!isProofId(entry.id)) {
    errors.push(`${where}: "id" ${JSON.stringify(entry.id)} must look like P1`);
  } else if (seen.has(entry.id)) {
    errors.push(`${where}: duplicate id; each proof criterion has one run`);
  } else {
    seen.add(entry.id);
  }
  for (const key of ["claim", "command"]) {
    if (!isNonEmptyString(entry[key])) errors.push(`${where}: "${key}" must be a non-empty string`);
  }
  const { expectExit, exitCode } = entry;
  if (!Number.isInteger(expectExit) || expectExit < 0 || expectExit > 255) {
    errors.push(`${where}: "expectExit" ${JSON.stringify(expectExit)} must be an integer 0-255`);
  }
  if (!Number.isSafeInteger(exitCode)) {
    errors.push(`${where}: "exitCode" ${JSON.stringify(exitCode)} must be an integer`);
  }
  const expected = transcriptPath(issue, String(entry.id));
  if (entry.transcript !== expected) {
    errors.push(
      `${where}: transcript ${JSON.stringify(entry.transcript)} must be ${JSON.stringify(expected)}`,
    );
  }
  errors.push(...hashErrors(entry, where));
  if (entry.expectOutput !== undefined) {
    const error = patternError(entry.expectOutput);
    if (error) errors.push(`${where}: "expectOutput" is not a regular expression (${error})`);
  }
  return errors;
}

/**
 * Errors of a run's hashes: `sourceHash` (whole tree) is required; `changeHash` (a `branchKeys`
 * value of `tools/lib/change-key.mjs`) is optional, because product-written bundles have none, and
 * the gate reports a run without one as stale.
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
 * only `evidence.json`, `review.json`, `criteria.json`, `summary.md` and the `P<n>.txt` transcripts
 * of its runs, and every run's transcript. Pure.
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

/**
 * Error strings for a parsed `criteria.json` of `issue`; empty when it is well-formed: `schema` 1,
 * `issue`, a non-empty `criteria` text whose sha256 is `hash`, a `frozenAt` date, and `changes`,
 * each with a date `at`, a sha256 `hash` and a non-empty `reason`. Pure.
 */
export function validateCriteria(record, issue) {
  const file = criteriaPath(issue);
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    return [`${file}: must be a JSON object`];
  }
  const errors = [];
  if (record.schema !== 1) {
    errors.push(`${file}: "schema" is ${JSON.stringify(record.schema)}, expected 1`);
  }
  if (record.issue !== issue) {
    errors.push(`${file}: "issue" is ${JSON.stringify(record.issue)}, expected ${issue}`);
  }
  if (!isNonEmptyString(record.criteria)) {
    errors.push(`${file}: "criteria" must be the non-empty normalised criteria text`);
  } else if (record.hash !== textHash(record.criteria)) {
    errors.push(`${file}: "hash" is not the sha256 of "criteria"; the frozen record was edited`);
  }
  if (typeof record.frozenAt !== "string" || !DATE.test(record.frozenAt)) {
    errors.push(`${file}: "frozenAt" ${JSON.stringify(record.frozenAt)} must be a YYYY-MM-DD date`);
  }
  if (!Array.isArray(record.changes)) {
    errors.push(`${file}: "changes" must be an array`);
  } else {
    record.changes.forEach((change, i) => errors.push(...validateChange(change, i, file)));
  }
  return errors;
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

/**
 * Reads and validates the bundle of `issue` under `root`.
 * Returns `{ bundle, errors }`: `bundle` is null when the file is missing or anything is wrong;
 * `errors` lists every problem with the file, its runs, and its folder.
 */
export function readBundle(root, issue) {
  const file = join(root, bundlePath(issue));
  if (!existsSync(file)) return { bundle: null, errors: [] };
  let bundle;
  try {
    bundle = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { bundle: null, errors: [`${bundlePath(issue)}: invalid JSON (${error.message})`] };
  }
  const entries = readdirSync(join(root, bundleDir(issue)), { withFileTypes: true })
    .map((e) => ({ name: e.name, isFile: e.isFile() }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const errors = [...validateBundle(bundle, issue), ...validateFolder(entries, bundle, issue)];
  return errors.length === 0 ? { bundle, errors } : { bundle: null, errors };
}
