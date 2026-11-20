// Independent review record: `.trellis/evidence/<N>/review.json`, written by the author from the
// findings of a second agent (skill `review-pr`). This module is the one implementation: the
// `review` gate check, `ticket.mjs ship` and the CLI below all use it.
//
//   node tools/review.mjs hash    print the changedHash of the current diff against origin/main
//   node tools/review.mjs check   validate review.json for the current <branchPrefix><N>-… branch
//
// The check proves that a review took place on the current diff and that its blocker and major
// findings were answered. It does not prove that the review was good.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { EVIDENCE_ROOT, reviewPath } from "./lib/evidence-bundle.mjs";
import { branchPattern, changedFiles, ticketBranch } from "./lib/git.mjs";
import { ROOT } from "./lib/sh.mjs";

/** Finding severities, most severe first. */
export const SEVERITIES = ["blocker", "major", "minor", "nit"];
const VERDICTS = ["approve", "changes-requested"];
/** Severities whose findings need a resolution before ship. */
const MUST_RESOLVE = new Set(["blocker", "major"]);
const RESOLUTION = /^(fixed|ticket:#[1-9]\d*|wontfix: \S.*)$/;
const HASH = /^[0-9a-f]{64}$/;
const OID = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const KEYS = ["schema", "issue", "reviewer", "changedHash", "verdict", "findings"];
const FINDING_KEYS = ["severity", "file", "line", "summary", "resolution"];
/** Paths per `git hash-object` call, well below any argument-length limit. */
const HASH_BATCH = 200;

/** Next step for every review problem: gate `fix:` line, `check` and `ship` refusals. */
export const REVIEW_HINT = "follow the review-pr skill (.agents/skills/review-pr/SKILL.md)";

/** Changed files that a review covers: everything outside `.trellis/evidence/`. Pure. */
export function reviewedFiles(files) {
  return files.filter((file) => !file.startsWith(EVIDENCE_ROOT));
}

/** A review is required when a reviewed file does not end in `.md`. Pure. */
export function reviewRequired(files) {
  return reviewedFiles(files).some((file) => !file.endsWith(".md"));
}

/** sha256 over `path\0oid\n` lines sorted by path; `entries` is `[{ path, oid }]`. Pure. */
export function hashEntries(entries) {
  const hash = createHash("sha256");
  const sorted = entries.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const { path, oid } of sorted) hash.update(`${path}\0${oid}\n`);
  return hash.digest("hex");
}

/** Runs git in `root`; returns stdout only, so warnings on stderr never mix into parsed output. */
function git(root, args, input) {
  const result = spawnSync("git", args, {
    cwd: root,
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? result.stderr.trim();
    throw new Error(`git ${args.join(" ")} failed (exit ${result.status}): ${detail}`);
  }
  return result.stdout;
}

/** Blob ids of regular files, passed as arguments (never `--stdin-paths`, which unquotes `"…"`). */
function hashFiles(root, paths) {
  const oids = [];
  for (let i = 0; i < paths.length; i += HASH_BATCH) {
    const batch = paths.slice(i, i + HASH_BATCH);
    const out = git(root, ["hash-object", "--", ...batch]).split("\n");
    if (out.at(-1) === "") out.pop();
    if (out.length !== batch.length || !out.every((oid) => OID.test(oid))) {
      throw new Error(`git hash-object returned ${out.length} ids for ${batch.length} files`);
    }
    oids.push(...out);
  }
  return oids;
}

/**
 * `changedHash` of `files` (repo-relative, under `root`): a regular file's oid is the
 * `git hash-object` of its working-tree content, a symlink's the blob id of its target; a path that
 * no longer holds a file or symlink (missing, under a file, now a directory) is `deleted`.
 */
export function changedHash(files = reviewedFiles(changedFiles()), root = ROOT) {
  const entries = [];
  const regular = [];
  for (const path of files) {
    let stat = null;
    try {
      stat = lstatSync(join(root, path));
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
    if (stat?.isSymbolicLink()) {
      const oid = git(root, ["hash-object", "--stdin"], readlinkSync(join(root, path))).trim();
      entries.push({ path, oid });
    } else if (stat?.isFile()) {
      regular.push(path);
    } else {
      entries.push({ path, oid: "deleted" });
    }
  }
  const oids = hashFiles(root, regular);
  regular.forEach((path, i) => entries.push({ path, oid: oids[i] }));
  return hashEntries(entries);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKeys(value, keys, where) {
  return Object.keys(value)
    .filter((key) => !keys.includes(key))
    .map((key) => `${where}: unknown key "${key}"`);
}

function validateFinding(finding, i, file) {
  const where = `${file}: findings[${i}]`;
  if (!isObject(finding)) return [`${where}: must be an object`];
  const errors = unknownKeys(finding, FINDING_KEYS, where);
  const { severity, line, resolution } = finding;
  if (!SEVERITIES.includes(severity)) {
    errors.push(
      `${where}: "severity" ${JSON.stringify(severity)} must be one of ${SEVERITIES.join(", ")}`,
    );
  }
  if (!isNonEmptyString(finding.file)) errors.push(`${where}: "file" must be a non-empty string`);
  if (line !== null && !(Number.isInteger(line) && line > 0)) {
    errors.push(`${where}: "line" ${JSON.stringify(line)} must be a positive integer or null`);
  }
  if (!isNonEmptyString(finding.summary)) {
    errors.push(`${where}: "summary" must be a non-empty string`);
  }
  const format = '"fixed", "ticket:#<n>", or "wontfix: <reason>"';
  if (resolution === undefined) {
    if (MUST_RESOLVE.has(severity)) {
      errors.push(`${where}: ${severity} finding has no "resolution"; it needs ${format}`);
    }
  } else if (typeof resolution !== "string" || !RESOLUTION.test(resolution)) {
    errors.push(`${where}: "resolution" ${JSON.stringify(resolution)} must be ${format}`);
  }
  return errors;
}

/**
 * Error strings for the review record of `issue`, empty when it is complete and current. `review`
 * is the parsed file or null when it is missing; `currentHash` is `changedHash()` now. Pure.
 */
export function validateReview(review, { issue, currentHash }) {
  const file = reviewPath(issue);
  if (review === null) {
    return [
      `${file} is missing; have a second agent review the diff and record it: ${REVIEW_HINT}`,
    ];
  }
  if (!isObject(review)) return [`${file}: must be a JSON object`];
  const errors = unknownKeys(review, KEYS, file);
  if (review.schema !== 1) {
    errors.push(`${file}: "schema" is ${JSON.stringify(review.schema)}, expected 1`);
  }
  if (review.issue !== issue) {
    errors.push(`${file}: "issue" is ${JSON.stringify(review.issue)}, expected ${issue}`);
  }
  if (!isNonEmptyString(review.reviewer)) {
    errors.push(`${file}: "reviewer" must name the harness and agent that reviewed`);
  }
  if (typeof review.changedHash !== "string" || !HASH.test(review.changedHash)) {
    errors.push(
      `${file}: "changedHash" must be 64 lowercase hex characters (node tools/review.mjs hash)`,
    );
  } else if (review.changedHash !== currentHash) {
    errors.push(
      `${file}: "changedHash" is stale: the branch's files changed since the review (now ${currentHash}); send the changed files back to the reviewer`,
    );
  }
  if (!VERDICTS.includes(review.verdict)) {
    errors.push(
      `${file}: "verdict" ${JSON.stringify(review.verdict)} must be "approve" or "changes-requested"`,
    );
  }
  if (!Array.isArray(review.findings)) {
    errors.push(`${file}: "findings" must be an array (empty when the reviewer found nothing)`);
  } else {
    review.findings.forEach((finding, i) => errors.push(...validateFinding(finding, i, file)));
    if (review.verdict === "changes-requested" && review.findings.length === 0) {
      errors.push(`${file}: verdict "changes-requested" without findings; copy every finding`);
    }
  }
  return errors;
}

/** Reads `review.json` of `issue` under `root`: `{ review, errors }`, review null when missing. */
export function readReview(root, issue) {
  const file = join(root, reviewPath(issue));
  if (!existsSync(file)) return { review: null, errors: [] };
  try {
    return { review: JSON.parse(readFileSync(file, "utf8")), errors: [] };
  } catch (error) {
    return { review: null, errors: [`${reviewPath(issue)}: invalid JSON (${error.message})`] };
  }
}

/**
 * Review state of the checkout at `root`: `{ status: "skip", reason }` off a ticket branch or when
 * only Markdown changed, otherwise `{ status: "pass" | "fail", output }`. The branch prefix comes
 * from the policy under `policyRoot` (the judging tools' repo); a policy that cannot be read fails.
 */
export function reviewCheck(env = process.env, root = ROOT, policyRoot = ROOT) {
  let target;
  try {
    target = ticketBranch({ root, env, policyRoot });
  } catch (error) {
    return { status: "fail", output: error.message };
  }
  const { branch, prefix, issue } = target;
  if (issue === null) {
    return { status: "skip", reason: `branch "${branch}" is not ${branchPattern(prefix)}` };
  }
  const files = reviewedFiles(changedFiles("origin/main", root));
  if (!reviewRequired(files)) {
    return { status: "skip", reason: `no changed file outside ${EVIDENCE_ROOT} except *.md` };
  }
  const { review, errors } = readReview(root, issue);
  if (errors.length) return { status: "fail", output: errors.join("\n") };
  const problems = validateReview(review, { issue, currentHash: changedHash(files, root) });
  if (problems.length) return { status: "fail", output: problems.join("\n") };
  const n = review.findings.length;
  return {
    status: "pass",
    output: `${reviewPath(issue)}: ${review.verdict} by ${review.reviewer}, ${n} finding${n === 1 ? "" : "s"}, current`,
  };
}

/**
 * The record `ship` shows on the PR, from `readReview`'s result `read`: `{ review, errors }`.
 * A record is required when `required`; one that exists is validated even when it is not. Pure.
 */
export function prReview({ read, required, issue, currentHash }) {
  if (read.errors.length) return { review: null, errors: read.errors };
  if (read.review === null && !required) return { review: null, errors: [] };
  const errors = validateReview(read.review, { issue, currentHash });
  return { review: errors.length ? null : read.review, errors };
}

/** Inline code for a table cell: no Markdown, mention or closing keyword is rendered inside. */
export function codeSpan(text) {
  const t = String(text)
    .replace(/\r\n?|\n/g, " ")
    .replaceAll("|", "\\|");
  const longest = Math.max(0, ...(t.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  return longest ? `${fence} ${t} ${fence}` : `${fence}${t}${fence}`;
}

/** Markdown for the `## Review` section of a PR body; `review` comes from `prReview`. Pure. */
export function renderReview(review) {
  if (review === null) return "No review recorded: the diff changes only Markdown.";
  const head = `Reviewer: ${codeSpan(review.reviewer)}. Verdict: **${review.verdict}**.`;
  if (review.findings.length === 0) return `${head}\n\nNo findings.`;
  const rows = review.findings.map((f) => {
    const where = f.line === null ? f.file : `${f.file}:${f.line}`;
    const resolution = f.resolution === undefined ? "–" : codeSpan(f.resolution);
    return `| ${f.severity} | ${codeSpan(where)} | ${codeSpan(f.summary)} | ${resolution} |`;
  });
  return [
    head,
    "",
    "| severity | where | finding | resolution |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function main(argv) {
  const [command, ...rest] = argv;
  if (rest.length > 0 || (command !== "hash" && command !== "check")) {
    console.error("usage: node tools/review.mjs hash|check");
    return 1;
  }
  if (command === "hash") {
    const files = reviewedFiles(changedFiles());
    if (files.length === 0) {
      console.error(
        `review: no changed file outside ${EVIDENCE_ROOT} against origin/main; nothing to review`,
      );
      return 1;
    }
    console.log(changedHash(files));
    return 0;
  }
  let target;
  try {
    target = ticketBranch();
  } catch (error) {
    console.error(`review: ${error.message}`);
    return 1;
  }
  if (target.issue === null) {
    console.error(
      `review: branch "${target.branch}" is not ${branchPattern(target.prefix)}; start the ticket first: node tools/ticket.mjs start <N>`,
    );
    return 1;
  }
  const result = reviewCheck();
  if (result.status === "skip") {
    console.log(`review: not required (${result.reason})`);
    return 0;
  }
  if (result.status === "pass") {
    console.log(result.output);
    return 0;
  }
  console.error(result.output);
  return 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    // Git failures (no origin/main, not a repository) end in the error and the next step.
    console.error(
      `review: ${error.message}\nnext: run git fetch origin in the repo root, then retry`,
    );
    process.exitCode = 1;
  }
}
