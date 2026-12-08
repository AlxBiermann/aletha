## Summary

`ship` turns the newest `start --allow-overlap` comment by the App or the code owner into a to-do in
the PR. It read the comments through `gh issue view --json comments`, which shows the App's bot as
the plain `aletha-ai-workflow-agent`, a name any user can still register, and it dropped `[bot]`
before comparing. A stranger with that name could have chosen the reason the PR shows you. `ship`
now reads the comments through the REST API and trusts the App only as
`aletha-ai-workflow-agent[bot]` flagged as a bot, which no user account can be.

## Changes

- `ship` reads issue comments through `gh api repos/<repo>/issues/<n>/comments` (`issueComments` in
  `tools/ticket/github.mjs`), which keeps the `[bot]` login and the account type.
- `overlapTodo` matches each trusted login exactly (case aside); a `[bot]` login counts only with
  the bot flag. A comment by a user named `aletha-ai-workflow-agent` is ignored.
- `docs/architecture/parallel-work.md` says how the App is told apart from a user of the same
  name. `fetchIssue` keeps its `comments` option for `answers` (#736, PR #750); its doc says such
  comment authors carry no bot flag, so trust needs `issueComments`.

## After merge

none

## Risks and deviations

- Scope grew by `tools/ticket/commands/ship.mjs`, `tools/ticket/commands/ship-merge.mjs` (where
  `ship` reads the comments) and `tools/ticket/commands/scenarios.test.mjs` (its stub `gh` answers
  the new REST read); all three are added to the issue's Scope.
- `ship` now always makes one more `gh api` call for the comments, paginated at 100 per page.

## Untested until merge

- The REST comment read against GitHub itself: the tests use a stub `gh`. Checked by hand that
  `gh api repos/AlxBiermann/aletha/issues/742/comments` reports the App's comment as
  `aletha-ai-workflow-agent[bot]` with type `Bot`, while `gh issue view 742 --json comments` shows
  `aletha-ai-workflow-agent` with no bot flag.
