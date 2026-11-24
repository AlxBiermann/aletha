// `ticket.mjs block <N> "<question>"`: parks a ticket on a question only a human can answer.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../lib/sh.mjs";
import {
  UsageError,
  issueNumber,
  markerPath,
  parseArgs,
  postComment,
  say,
  worktrees,
} from "../cli.mjs";
import { fetchIssue, ghJson, ghOk } from "../github.mjs";
import { trackerFor } from "../tracker/index.mjs";
import { markerRoot } from "../worktree.mjs";

/**
 * `block`, safe to re-run: label, status and marker first, the comment last, and no second comment
 * when the issue's last comment already has this text. `ops`: `addLabel()`, `setStatus()`,
 * `writeMarker()`, `lastComment()` → body or null, `postComment(text)`. Returns whether it posted.
 */
export function blockTicket(comment, ops) {
  ops.addLabel();
  ops.setStatus();
  ops.writeMarker();
  if (ops.lastComment()?.trim() === comment.trim()) return false;
  ops.postComment(comment);
  return true;
}

/** `block`'s marker, in the worktree that holds #n's branch (its stop hook reads it), else here. */
function writeBlockedMarker(prefix, n, question) {
  const root = markerRoot(worktrees(), prefix, n, ROOT);
  mkdirSync(join(root, ".trellis", ".cache"), { recursive: true });
  writeFileSync(markerPath(n, root), `${question}\n`);
}

export function cmdBlock(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length !== 2) throw new UsageError('block takes <N> and "<question>"');
  const n = issueNumber(positional[0]);
  const question = positional[1].trim();
  if (!question) throw new UsageError("question must not be empty");
  const policy = ctx.policy;
  const repo = policy.board.repo;

  const issue = fetchIssue(repo, n);
  const board = trackerFor(policy);
  const backlog = board.option("Status", "Backlog");
  const comment = [
    "**Blocked: needs a human decision.**",
    "",
    question,
    "",
    "Answer here, remove the `needs-human` label, and move the ticket back to Ready.",
    "",
  ].join("\n");
  const posted = blockTicket(comment, {
    addLabel: () => ghOk(["issue", "edit", String(n), "-R", repo, "--add-label", "needs-human"]),
    setStatus: () => board.ensureStatus(n, issue.url, backlog),
    writeMarker: () => writeBlockedMarker(policy.branchPrefix, n, question),
    lastComment: () => {
      const view = ghJson(["issue", "view", String(n), "-R", repo, "--json", "comments"]);
      return (view.comments ?? []).at(-1)?.body ?? null;
    },
    postComment: (text) => postComment(repo, n, text),
  });
  if (!posted) say(`block: #${n} already has this question as its last comment`);
  say(`blocked: #${n} (label needs-human, status Backlog); stop here`);
}
