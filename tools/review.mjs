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
//   node tools/review.mjs brief …      print what a reviewer gets (tools/lib/review-brief.mjs)
//   node tools/review.mjs test-delta   list deleted tests and lost assertions, advice only
//                                 (tools/lib/test-delta.mjs)
//
// The check proves that a review took place on the current diff and that its blocker and major
// findings were answered. It does not prove that the review was good.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRow, main as rowMain } from "./gate/checks/tool.mjs";
import { CONTEXT_LINES, changeKey } from "./lib/change-key.mjs";
import { readBundle, reviewPath } from "./lib/evidence-bundle.mjs";
import { branchPattern, ticketBranch } from "./lib/git.mjs";
import { roundsErrors, roundsLine } from "./lib/review-rounds.mjs";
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
const KEYS = ["schema", "issue", "reviewer", "changedHash", "verdict", "rounds", "findings"];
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

function severityError({ severity }, where) {
  if (SEVERITIES.includes(severity)) return null;
  return `${where}: "severity" ${JSON.stringify(severity)} must be one of ${SEVERITIES.join(", ")}`;
}

function lineError({ line }, where) {
  if (line === null || (Number.isInteger(line) && line > 0)) return null;
  return `${where}: "line" ${JSON.stringify(line)} must be a positive integer or null`;
}

/** The `resolution` error, or null: optional below major, and in `RESOLUTION`'s form when set. */
function resolutionError({ severity, resolution }, where) {
  const format = '"fixed", "ticket:#<n>", or "wontfix: <reason>"';
  if (resolution === undefined) {
    if (!MUST_RESOLVE.has(severity)) return null;
    return `${where}: ${severity} finding has no "resolution"; it needs ${format}`;
  }
  if (typeof resolution === "string" && RESOLUTION.test(resolution)) return null;
  return `${where}: "resolution" ${JSON.stringify(resolution)} must be ${format}`;
}

/**
 * The checks of one finding in the order its errors are reported: each gives an error, a list or
 * null.
 */
const FINDING_CHECKS = [
  (finding, where) => unknownKeys(finding, FINDING_KEYS, where),
  severityError,
  (finding, where) =>
    isNonEmptyString(finding.file) ? null : `${where}: "file" must be a non-empty string`,
  lineError,
  (finding, where) =>
    isNonEmptyString(finding.summary) ? null : `${where}: "summary" must be a non-empty string`,
  resolutionError,
];

function validateFinding(finding, i, file) {
  const where = `${file}: findings[${i}]`;
  if (!isObject(finding)) return [`${where}: must be an object`];
  return FINDING_CHECKS.flatMap((check) => check(finding, where) ?? []);
}

/** The `changedHash` error, or null: 64 lowercase hex characters equal to the branch's key now. */
function changedHashError({ changedHash }, { file, current }) {
  if (typeof changedHash !== "string" || !HASH.test(changedHash)) {
    return `${file}: "changedHash" must be 64 lowercase hex characters (node tools/review.mjs hash)`;
  }
  if (changedHash === current) return null;
  return `${file}: "changedHash" is stale: the branch's own change differs from the reviewed one (its edit, or a merge of main inside or within ${CONTEXT_LINES} lines of its hunks; now ${current}); send the reviewer the diff since the reviewed commit`;
}

function verdictError({ verdict }, { file }) {
  if (VERDICTS.includes(verdict)) return null;
  return `${file}: "verdict" ${JSON.stringify(verdict)} must be "approve" or "changes-requested"`;
}

/** Each finding's errors, then a "changes-requested" verdict without findings. */
function findingsErrors({ findings, verdict }, { file }) {
  if (!Array.isArray(findings)) {
    return `${file}: "findings" must be an array (empty when the reviewer found nothing)`;
  }
  const errors = findings.flatMap((finding, i) => validateFinding(finding, i, file));
  if (verdict === "changes-requested" && findings.length === 0) {
    errors.push(`${file}: verdict "changes-requested" without findings; copy every finding`);
  }
  return errors;
}

/** The checks of a review record in the order its errors are reported. */
const REVIEW_CHECKS = [
  (review, { file }) => unknownKeys(review, KEYS, file),
  ({ schema }, { file }) =>
    schema === 1 ? null : `${file}: "schema" is ${JSON.stringify(schema)}, expected 1`,
  (review, { file, issue }) =>
    review.issue === issue
      ? null
      : `${file}: "issue" is ${JSON.stringify(review.issue)}, expected ${issue}`,
  ({ reviewer }, { file }) =>
    isNonEmptyString(reviewer)
      ? null
      : `${file}: "reviewer" must name the harness and agent that reviewed`,
  changedHashError,
  verdictError,
  (review, { file }) => roundsErrors(review, file),
  findingsErrors,
];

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
  const context = { file, issue, current };
  return REVIEW_CHECKS.flatMap((check) => check(review, context) ?? []);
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
  const rounds = roundsLine(review.rounds);
  const verdict = `Reviewer: ${codeSpan(review.reviewer)}. Verdict: **${review.verdict}**.`;
  const head = rounds === "" ? verdict : `${verdict} ${rounds}`;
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

/**
 * The subcommands only a person or agent runs, loaded on demand: the gate's judge copy runs this
 * file with nothing installed next to it, and test-delta needs TypeScript.
 */
const ON_DEMAND = {
  async brief(argv) {
    const { briefCommand } = await import("./lib/review-brief.mjs");
    return briefCommand(argv, { readReview, reviewRequired, severities: SEVERITIES });
  },
  async "test-delta"(argv) {
    const { testDeltaCommand } = await import("./lib/test-delta.mjs");
    return testDeltaCommand(argv);
  },
};

function main(argv) {
  const [command, ...rest] = argv;
  if (rest.length > 0 || (command !== "hash" && command !== "check")) {
    console.error("usage: node tools/review.mjs hash|check|brief …|test-delta");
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
      const [command = "", ...rest] = argv;
      const onDemand = Object.hasOwn(ON_DEMAND, command);
      process.exitCode = await (onDemand ? ON_DEMAND[command](rest) : main(argv));
    } catch (error) {
      // Git failures (no origin/main, not a repository) end in the error and the next step; the
      // other errors name their own.
      const next = error.message.startsWith("git ") ? `\nnext: ${GIT_NEXT}` : "";
      console.error(`review: ${error.message}${next}`);
      process.exitCode = 1;
    }
  }
}
