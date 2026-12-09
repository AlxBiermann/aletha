// CLI of the Approve step of the job `protected-paths` (.github/workflows/protected-paths.yml),
// which runs it from the base branch, never from the pull request:
//   node tools/ci/ticket-author.mjs < pr.json
// Reads pull request $PR of $REPO as `gh api repos/<repo>/pulls/<n>` prints it, finds the tickets
// it closes (`ticketNumbers`: a closing keyword in its body, its head branch `<branchPrefix><N>-…`;
// and GitHub's own `closingIssuesReferences`, which holds sidebar links too), reads each one's
// author with `gh api repos/$REPO/issues/<N>` and prints one line. Exit 0 with `approve: …` when
// no ticket is named or every one was written by `policy.codeOwner` or the App's bot (`APP_BOT`,
// REST type `Bot`), the set `ship` trusts (#742); exit 1 with `withhold: …` otherwise, and on any
// error. The step approves only on exit 0 with one `approve: ` line (fail closed).
// It runs in a base checkout without `pnpm install`, so it imports only node: modules and
// dependency-free files of tools/lib/.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { issueFromBranch } from "../lib/git.mjs";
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
 * A closing keyword and the issue it names: `#N`, `owner/repo#N` or the issue's URL, after an
 * optional colon, Markdown emphasis (`*` or `_`) and any white space, newlines and NBSP included
 * (https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue).
 * The keyword is delimited by non-alphanumerics rather than `\b`, so `__Fixes__` counts.
 * Wider than GitHub's own reading on purpose: a number too many can only withhold.
 */
const CLOSING =
  /(?<![A-Za-z0-9])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?![A-Za-z0-9])[*_:]*\s+[*_]*(?:([\w.-]+\/[\w.-]+)#|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|#)([0-9]+)\b/gi;
/** GitHub's closing references of a pull request; `first` above MAX_TICKETS, so a full page withholds. */
const LINKED_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      closingIssuesReferences(first: 25) {
        pageInfo { hasNextPage }
        nodes { number repository { nameWithOwner } }
      }
    }
  }
}`;

/** The issues of `repo` a closing keyword in `body` names. */
function bodyTickets(body, repo) {
  if (typeof body !== "string") return [];
  const numbers = [];
  for (const [, slug, urlSlug, n] of body.matchAll(CLOSING)) {
    const named = slug ?? urlSlug;
    if (named === undefined || named.toLowerCase() === repo.toLowerCase()) numbers.push(Number(n));
  }
  return numbers;
}

/**
 * The tickets pull request `pr` (REST) names, ascending: each issue of `repo` a closing keyword in
 * its body names, and the one its head branch names (`issueFromBranch`, as `ship` reads it). Pure.
 */
export function ticketNumbers(pr, { repo, branchPrefix }) {
  const numbers = new Set(bodyTickets(pr?.body, repo));
  const ref = pr?.head?.ref;
  const fromBranch = typeof ref === "string" ? issueFromBranch(ref, branchPrefix) : null;
  if (fromBranch !== null) numbers.add(fromBranch);
  return [...numbers].filter((n) => Number.isSafeInteger(n) && n > 0).sort((a, b) => a - b);
}

/**
 * Whether REST `issue`'s author is `codeOwner` (case ignored) or the App's bot `APP_BOT` with type
 * `Bot`. A missing author is untrusted. This is `trustedAuthor` (tools/ticket/github.mjs) over the
 * App's identity, plus the bot flag; it is not imported because that module's import tree is most
 * of tools/ticket/, and one package import anywhere in it would break this install-free judge.
 * Pure.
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
    return { approve: true, line: "approve: the pull request names no ticket" };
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

/** `gh` with `args`, its stdout parsed as JSON; throws `what` when it fails. */
function ghJson(args, what) {
  let out;
  try {
    out = execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    throw new Error(`cannot read ${what}`);
  }
  return JSON.parse(out);
}

/** The issues of `repo` GitHub links to pull request `pr` as closing; throws on a full page. */
function linkedTickets(repo, pr) {
  const [owner, name] = repo.split("/");
  const json = ghJson(
    [
      "api",
      "graphql",
      "-f",
      `query=${LINKED_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
    ].concat(["-F", `number=${pr}`]),
    `the closing references of PR #${pr}`,
  );
  const refs = json?.data?.repository?.pullRequest?.closingIssuesReferences;
  if (!Array.isArray(refs?.nodes) || refs.pageInfo?.hasNextPage !== false) {
    throw new Error(`the closing references of PR #${pr} are incomplete or unreadable`);
  }
  return refs.nodes
    .filter((node) => node?.repository?.nameWithOwner?.toLowerCase() === repo.toLowerCase())
    .map((node) => node.number);
}

/** The verdict line and exit code for pull request `pr` under the process environment. */
function main(pr, env) {
  const repo = env.REPO ?? "";
  if (!REPO.test(repo)) throw new Error(`REPO is not <owner>/<repo>: ${JSON.stringify(repo)}`);
  const number = env.PR ?? "";
  if (!/^[1-9][0-9]*$/.test(number))
    throw new Error(`PR is not a number: ${JSON.stringify(number)}`);
  const policy = loadPolicy();
  const numbers = [
    ...new Set([
      ...ticketNumbers(pr, { repo, branchPrefix: policy.branchPrefix }),
      ...linkedTickets(repo, number),
    ]),
  ].sort((a, b) => a - b);
  if (numbers.length > MAX_TICKETS) {
    throw new Error(
      `the pull request names ${String(numbers.length)} tickets, more than ${String(MAX_TICKETS)}`,
    );
  }
  const issues = numbers.map((n) => ({
    ...ghJson(["api", `repos/${repo}/issues/${String(n)}`], `ticket #${String(n)} of ${repo}`),
    number: n,
  }));
  return verdict(issues, policy.codeOwner);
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
