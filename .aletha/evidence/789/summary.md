## Summary

Since #742 `ship` sends a stranger's ticket to you, but CI's `protected-paths` check still approved
such a PR as `github-actions[bot]` when it touched only `agentPaths`, and for an all-unowned PR that
approval is the only review the `main` ruleset needs. Now the check withholds its approval, and
withdraws an earlier one of the bot, when a ticket the PR names was written by anyone but you
(`codeOwner`) or the agent App. A PR whose ticket you or the App wrote, or that names no ticket, is
approved as before; `ship` always names it. The check runs only base-branch code
(`pull_request_target`), never the PR's.

## Changes

- The Approve step of `.github/workflows/protected-paths.yml` runs
  `node tools/ci/ticket-author.mjs` on the PR it read and approves only on exit 0 with one
  `approve: ` line. Anything else dismisses every approval of `github-actions[bot]` on the PR, at
  any head, writes a notice and an "Approval withheld" step summary, and keeps the check green; if
  the approvals cannot be listed or dismissed, it labels the PR `protected-paths` and fails.
- `tools/ci/ticket-author.mjs` takes the tickets the PR names: a closing keyword in its body
  (`#N`, `AlxBiermann/aletha#N` or the issue's URL, with emphasis, newlines or NBSP), the head
  branch `agent/<N>-…` (read as `ship` reads it) and GitHub's linked closing issues (GraphQL
  `closingIssuesReferences`, sidebar links included). It reads each ticket's author with `gh api`
  and trusts only the code owner (case ignored) or `aletha-ai-workflow-agent[bot]` with type
  `Bot`. An unreadable ticket or link list, a full page of links, or more than 20 tickets withholds
  too.
- `docs/architecture/code-owner-enforcement.md` ("Ticket author in CI") and
  `docs/architecture/protected-paths.md` say both `ship` and CI enforce the author rule, CI for a
  PR that names its ticket.

## After merge

none

## Risks and deviations

- The App's login `aletha-ai-workflow-agent[bot]` is named in `tools/ci/ticket-author.mjs`
  (`APP_BOT`): CI has no App token to read the slug, and the policy has no field for it. If the App
  is renamed, its tickets wait for you until that line changes (fail closed).
- A PR that names no ticket (no closing keyword, no ticket branch, no linked issue) is approved as
  before, as the ticket asks.
- The trust check repeats `trustedAuthor` (`tools/ticket/github.mjs`) instead of importing it: CI
  runs the script without `pnpm install`, and that module's import tree is most of
  `tools/ticket/`.
- Scope: `tools/gate/checks/dead-code.json` (the new script is an entry the workflow runs) and
  `tools/gate/checks/protected-paths.test.mjs` (its job stub answers the new GraphQL read) were
  added to the issue's Scope.

## Untested until merge

- The Approve step's new branch and the GraphQL read run against real GitHub only on the first PR
  after merge; the tests run the step's script with a stub `gh` (`tools/ci/ticket-author.test.mjs`).
