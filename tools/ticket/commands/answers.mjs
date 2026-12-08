// `ticket.mjs answers <N>`: the code owner's comments on an issue, and nobody else's. On a public
// repository anyone can comment, so an agent reads an answer to `block` only through this command.
import { UsageError, issueNumber, parseArgs, say } from "../cli.mjs";
import { Refusal, fetchIssue } from "../github.mjs";

const loginKey = (login) => (login ?? "").toLowerCase();

/**
 * What `answers` prints for issue `n`: each comment whose author is `codeOwner` (login compared
 * without case), oldest first, as `--- @<login> <createdAt>` and its body; or one line saying there
 * is none. A comment GitHub reports as edited (`includesCreatedEdit`) gets ` (edited)` on its
 * header: it keeps its author, but anyone with write access may have changed its text.
 * `comments`: as `gh issue view --json comments` lists them.
 */
export function answersText(comments, codeOwner, n) {
  const owner = loginKey(codeOwner);
  const own = comments
    .filter((comment) => loginKey(comment.author?.login) === owner)
    .toSorted((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  if (own.length === 0) return `answers: no comment by @${codeOwner} on #${n}`;
  return own.map(renderComment).join("\n");
}

function renderComment(comment) {
  const edited = comment.includesCreatedEdit === true ? " (edited)" : "";
  return `--- @${comment.author.login} ${comment.createdAt}${edited}\n${comment.body ?? ""}`;
}

export function cmdAnswers(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length !== 1) throw new UsageError("answers takes <N>");
  const n = issueNumber(positional[0]);
  const { policy } = ctx;
  const codeOwner = policy.codeOwner;
  if (typeof codeOwner !== "string" || codeOwner === "") {
    throw new Refusal(
      "answers prints only the code owner's comments, and .aletha/policy.json names no codeOwner",
      "set codeOwner in .aletha/policy.json",
    );
  }
  const issue = fetchIssue(policy.board.repo, n, { comments: true });
  say(answersText(issue.comments ?? [], codeOwner, n));
}
