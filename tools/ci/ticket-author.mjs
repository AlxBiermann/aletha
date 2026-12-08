// CLI of the Approve step of the job `protected-paths` (.github/workflows/protected-paths.yml),
// which runs it from the base branch, never from the pull request:
//   node tools/ci/ticket-author.mjs < pr.json
// Reads the pull request as `gh api repos/<repo>/pulls/<n>` prints it, finds the tickets it closes
// (`ticketNumbers`: a closing keyword in its body, its head branch `<branchPrefix><N>-…`), reads
// each one's author with `gh api repos/$REPO/issues/<N>` and prints one line. Exit 0 with
// `approve: …` when no ticket is named or every one was written by `policy.codeOwner` or the App's
// bot (`APP_BOT`, REST type `Bot`), the set `ship` trusts (`trustedAuthor` in
// tools/ticket/github.mjs, #742); exit 1 with `withhold: …` otherwise, and on any error. The step
// approves only on exit 0 with an `approve: ` line, so anything else withholds (fail closed).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadPolicy } from "../lib/policy.mjs";

/**
 * The REST login of the GitHub App agents act as (AGENTS.md). CI holds no App token to ask for it,
 * so it is named here; after a rename of the App its tickets wait for the code owner until this
 * line changes (fail closed).
 */
export const APP_BOT = "aletha-ai-workflow-agent[bot]";
/** More named tickets than this is no ticket PR: withheld rather than read one by one. */
export const MAX_TICKETS = 20;

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/**
 * A closing keyword and the issue it names, as GitHub reads them: `#N`, `owner/repo#N` or the
 * issue's URL, after an optional colon (https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue).
 */
const CLOSING =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+(?:([\w.-]+\/[\w.-]+)#|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|#)([0-9]+)\b/gi;

/** The ticket number in `ref` when it is `<prefix><N>` or `<prefix><N>-…`, else null. */
function branchTicket(ref, prefix) {
  if (typeof ref !== "string" || !ref.startsWith(prefix)) return null;
  const match = /^([1-9][0-9]*)(?:-|$)/.exec(ref.slice(prefix.length));
  return match === null ? null : Number(match[1]);
}

/**
 * The tickets pull request `pr` (REST) closes, ascending: each issue of `repo` a closing keyword
 * in its body names, and the one its head branch names. Pure.
 */
export function ticketNumbers(pr, { repo, branchPrefix }) {
  const numbers = new Set();
  const body = typeof pr?.body === "string" ? pr.body : "";
  for (const [, slug, urlSlug, n] of body.matchAll(CLOSING)) {
    const named = slug ?? urlSlug;
    if (named === undefined || named.toLowerCase() === repo.toLowerCase()) numbers.add(Number(n));
  }
  const fromBranch = branchTicket(pr?.head?.ref, branchPrefix);
  if (fromBranch !== null) numbers.add(fromBranch);
  return [...numbers].filter((n) => Number.isSafeInteger(n) && n > 0).sort((a, b) => a - b);
}

/**
 * Whether REST `issue`'s author is `codeOwner` (case ignored) or the App's bot `APP_BOT` with type
 * `Bot`. A missing author is untrusted. Pure.
 */
function trustedTicket(issue, codeOwner) {
  const login = issue?.user?.login;
  if (typeof login !== "string" || typeof codeOwner !== "string") return false;
  const lower = login.toLowerCase();
  if (lower === codeOwner.toLowerCase()) return true;
  return lower === APP_BOT.toLowerCase() && issue.user.type === "Bot";
}

const describeTicket = (issue) =>
  `#${String(issue.number)} by ${typeof issue?.user?.login === "string" ? issue.user.login : "an unknown author"}`;

/**
 * The verdict on the tickets `issues` (REST, one per named ticket): `{ approve, line }`. Pure.
 */
export function verdict(issues, codeOwner) {
  if (issues.length === 0) {
    return {
      approve: true,
      line: "approve: the pull request names no ticket (no closing keyword, no ticket branch)",
    };
  }
  const strangers = issues.filter((issue) => !trustedTicket(issue, codeOwner));
  if (strangers.length === 0) {
    return { approve: true, line: `approve: ticket ${issues.map(describeTicket).join(", ")}` };
  }
  return {
    approve: false,
    line: `withhold: ticket ${strangers.map(describeTicket).join(", ")}: neither the code owner ${codeOwner} nor the App ${APP_BOT} wrote it`,
  };
}

/** Issue `n` of `repo` as `gh api` reads it, with its number set. */
function fetchIssue(repo, n) {
  let out;
  try {
    out = execFileSync("gh", ["api", `repos/${repo}/issues/${String(n)}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error(`cannot read ticket #${String(n)} of ${repo}`);
  }
  return { ...JSON.parse(out), number: n };
}

/** The verdict line and exit code for pull request `pr` under the process environment. */
function main(pr, env) {
  const repo = env.REPO ?? "";
  if (!REPO.test(repo)) throw new Error(`REPO is not <owner>/<repo>: ${JSON.stringify(repo)}`);
  const policy = loadPolicy();
  const numbers = ticketNumbers(pr, { repo, branchPrefix: policy.branchPrefix });
  if (numbers.length > MAX_TICKETS) {
    throw new Error(
      `the pull request names ${String(numbers.length)} tickets, more than ${String(MAX_TICKETS)}`,
    );
  }
  return verdict(
    numbers.map((n) => fetchIssue(repo, n)),
    policy.codeOwner,
  );
}

if (import.meta.main) {
  try {
    const result = main(JSON.parse(readFileSync(0, "utf8")), process.env);
    console.log(result.line);
    process.exitCode = result.approve ? 0 : 1;
  } catch (error) {
    console.log(`withhold: ${error.message}`);
    process.exitCode = 1;
  }
}
