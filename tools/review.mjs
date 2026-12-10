// Independent review record: `.aletha/evidence/<N>/review.json`, written by the author from the
// findings of a second agent (skill `review-pr`). This module is the one implementation: the
// `review` gate check, `ticket.mjs ship` and the CLI below all use it.
//
//   node tools/review.mjs hash    print the key a new review record holds (`changedHash`)
//   node tools/review.mjs check   validate review.json for the current <branchPrefix><N>-… branch
//   node tools/review.mjs check --root <dir>
//                                 the `review` row of .aletha/gate.json (#395, before Stage 0's
//                                 `run.mjs --row review`): `reviewCheck` of the tree at <dir>,
//                                 with this checkout's policy, through tools/gate/checks/tool.mjs
//                                 (findings and exit 1; nothing, a skip's reason, exit 0)
//
// The check proves that a review took place on the current diff and that its blocker and major
// findings were answered. It does not prove that the review was good.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRow, main as rowMain } from "./gate/checks/tool.mjs";
import { CONTEXT_LINES, changeKey } from "./lib/change-key.mjs";
import { readBundle, reviewPath } from "./lib/evidence-bundle.mjs";
import { branchPattern, ticketBranch } from "./lib/git.mjs";
import { ROOT } from "./lib/sh.mjs";
import { UNKEYED_ROOTS, branchFiles, keyedFiles } from "./lib/source-hash.mjs";

/** The roots no key and no review covers, as messages name them. */
const UNKEYED = `the unkeyed roots (${UNKEYED_ROOTS.join(", ")})`;

/** Finding severities, most severe first. */
export const SEVERITIES = ["blocker", "major", "minor", "nit"];
const VERDICTS = ["approve", "changes-requested"];
/** Severities whose findings need a resolution before ship. */
const MUST_RESOLVE = new Set(["blocker", "major"]);
const RESOLUTION = /^(fixed|ticket:#[1-9]\d*|wontfix: \S.*)$/;
const HASH = /^[0-9a-f]{64}$/;
const KEYS = ["schema", "issue", "reviewer", "changedHash", "verdict", "findings"];
const FINDING_KEYS = ["severity", "file", "line", "summary", "resolution"];

/** Next step for every review problem: gate `fix:` line, `check` and `ship` refusals. */
export const REVIEW_HINT = "follow the review-pr skill (.agents/skills/review-pr/SKILL.md)";
/** Next step after a git failure (no origin/main, not a repository). */
const GIT_NEXT = "run git fetch origin in the repo root, then retry";

/**
 * Changed files that a review covers: everything outside the unkeyed roots (`.aletha/evidence/`,
 * `.delos/receipts/`), the files the review's key covers. Pure.
 */
export function reviewedFiles(files) {
  return keyedFiles(files);
}

/** A review is required when a reviewed file does not end in `.md`. Pure. */
export function reviewRequired(files) {
  return reviewedFiles(files).some((file) => !file.endsWith(".md"));
}

/**
 * The keys the records of `issue` under `root` hold: each proof run's `changeHash` and the review
 * record's `changedHash`, where present; an unreadable review record holds none. Both are
 * `changeKey` values (`tools/lib/change-key.mjs`), so the review and the evidence go stale on the
 * same changes. A bundle `readBundle` reports errors for (a stray at an unkeyed root among them,
 * #955) throws, naming them: dropping its runs' keys would let `mergeKeepsKey` hold on the review
 * alone.
 */
export function recordedKeys(root, issue) {
  const { bundle, errors } = readBundle(root, issue);
  if (errors.length > 0) {
    const rest = errors.slice(1).map((e) => `\n  ${e}`);
    throw new Error(
      `the evidence bundle of #${issue} is invalid: ${errors[0]}${rest.join("")}\nfix or remove the named entries, then run again`,
    );
  }
  const keys = bundle === null ? [] : bundle.runs.map((r) => r.changeHash);
  keys.push(readReview(root, issue).review?.changedHash);
  return keys.filter((key) => typeof key === "string");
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
 * is the parsed file or null when it is missing; `current` is the branch's `changeKey` now. Pure.
 */
export function validateReview(review, { issue, current }) {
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
  } else if (review.changedHash !== current) {
    errors.push(
      `${file}: "changedHash" is stale: the branch's own change differs from the reviewed one (its edit, or a merge of main inside or within ${CONTEXT_LINES} lines of its hunks; now ${current}); send the reviewer the diff since the reviewed commit`,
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
  try {
    return branchReview(root, issue);
  } catch (error) {
    // Git failures (no origin/main, not a repository): the error and the next step.
    return { status: "fail", output: `${error.message}\nnext: ${GIT_NEXT}` };
  }
}

/** `reviewCheck` on ticket branch `issue`: the branch's diff, its record and the record's key. */
function branchReview(root, issue) {
  const files = branchFiles(root);
  if (!reviewRequired(files)) {
    return { status: "skip", reason: `no changed file outside ${UNKEYED} except *.md` };
  }
  const { review, errors } = readReview(root, issue);
  if (errors.length) return { status: "fail", output: errors.join("\n") };
  const problems = validateReview(review, { issue, current: changeKey(root, { files }) });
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
export function prReview({ read, required, issue, current }) {
  if (read.errors.length) return { review: null, errors: read.errors };
  if (read.review === null && !required) return { review: null, errors: [] };
  const errors = validateReview(read.review, { issue, current });
  return { review: errors.length ? null : read.review, errors };
}

/** A table cell: line breaks folded into one space each run, `|` escaped. */
export function cell(text) {
  return String(text)
    .replace(/[\r\n]+/g, " ")
    .replaceAll("|", "\\|");
}

/** Inline code for a table cell: no Markdown, mention or closing keyword is rendered inside. */
export function codeSpan(text) {
  const t = cell(text);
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
    const files = branchFiles();
    if (files.length === 0) {
      console.error(
        `review: no changed file outside ${UNKEYED} against origin/main; nothing to review`,
      );
      return 1;
    }
    console.log(changeKey(ROOT, { files }));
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
  const argv = process.argv.slice(2);
  if (argv[0] === "check" && argv[1] === "--root") {
    const row = checkRow((root) => reviewCheck(process.env, root));
    rowMain("review.mjs check", row, { argv: argv.slice(1), dir: "tools" });
  } else {
    try {
      process.exitCode = main(argv);
    } catch (error) {
      // Git failures (no origin/main, not a repository) end in the error and the next step.
      console.error(`review: ${error.message}\nnext: ${GIT_NEXT}`);
      process.exitCode = 1;
    }
  }
}
