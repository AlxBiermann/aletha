// `ticket.mjs lint <N>`: the ticket lint of issue N, as `start` applies it.
import { readdirSync } from "node:fs";
import { BASE_REF } from "../../lib/bundle.mjs";
import { addedAt } from "../../lib/git.mjs";
import { ROOT } from "../../lib/sh.mjs";
import { lintTicketBody, parseSections } from "../body.mjs";
import { UsageError, issueNumber, parseArgs, say } from "../cli.mjs";
import { Refusal, fetchIssue } from "../github.mjs";
import { SCOPE_GRAMMAR_FILE, legacyScopeNotice, predatesScopeGrammar } from "../scope.mjs";

/** The names at the repo root: a Scope note's code span starting with one reads as a repo path. */
export function repoTopLevel() {
  return new Set(readdirSync(ROOT));
}

/**
 * Ticket lint of the fetched `issue` of `repo`. An issue created before the Scope grammar reached
 * `origin/main` (#158) keeps a `## Scope` that does not parse; the notice saying so is printed.
 */
export function lintIssue(repo, issue) {
  const body = issue.body ?? "";
  const legacyScope = predatesScopeGrammar(issue.createdAt, addedAt(SCOPE_GRAMMAR_FILE, BASE_REF));
  if (legacyScope) {
    const scope = parseSections(body).sections.get("Scope") ?? "";
    const notice = legacyScopeNotice(issue.number, scope, repo);
    if (notice !== null) say(notice);
  }
  return lintTicketBody(body, { legacyScope, topLevel: repoTopLevel() });
}

export function cmdLint(args, ctx) {
  const { positional } = parseArgs(args);
  if (positional.length !== 1) throw new UsageError("lint takes exactly one issue number");
  const n = issueNumber(positional[0]);
  const repo = ctx.policy.board.repo;
  const errors = lintIssue(repo, fetchIssue(repo, n));
  if (errors.length) {
    for (const error of errors) process.stderr.write(`#${n}: ${error}\n`);
    throw new Refusal(
      `#${n} is not agent-ready (${errors.length} problem(s))`,
      `fix the body following .github/ISSUE_TEMPLATE/ticket.md: gh issue edit ${n} -R ${repo} --body-file <file>`,
    );
  }
  say(`#${n}: ok`);
}
