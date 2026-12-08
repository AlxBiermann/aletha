## Summary

The ticket asked that agents read issue and pull-request comments only through
`node tools/ticket.mjs answers <N>`, which prints the code owner's comments and nothing else. The
command guard now denies every other way to read comments, reviews or the timeline with `gh`, also
behind the wrappers it already sees through, and its reason names `ticket.mjs answers`. Writing a
comment and reading a ticket's body stay allowed.

## Changes

- `gh issue view` and `gh pr view` with `-c` or `--comments` are denied.
- `gh issue|pr view|list|status` with a `--json` field list holding `comments`, `reviews` or
  `latestReviews` (`--json a,b` or `--json=a,b`) is denied.
- `gh api` on a comment, review or timeline path (`issues/comments`, `issues/<n>/comments`,
  `issues/<n>/timeline`, `pulls/comments`, `pulls/<n>/comments`, `pulls/<n>/reviews`), with or
  without host, leading slash or query, is denied, for any method.
- `gh api graphql` is denied when its query names `comments`, `reviews` or `timelineItems`, or
  comes from a file the guard cannot read (`-F query=@file`, and also `--input`).
- The deny reason names `node tools/ticket.mjs answers <N>` and `gh issue view <N> --json body`.
- `AGENTS.md` gets the rule row, enforced by `hook:command-guard`;
  `docs/architecture/harness-guard.md` lists the new denial.
- The settings-endpoint check (`rulesets`, branch protection) moved from `command-guard.mjs` into
  `apiRule` in `command-guard-rules.mjs`, unchanged in behaviour, so the guard file does not grow
  past its ratchet baseline.

## After merge

none

## Risks and deviations

- `gh api graphql --input <file>` is denied too, beyond the ticket's list: like `-F query=@file`,
  the guard cannot read the query.
- A GraphQL query is matched case-insensitively on the substrings `comments`, `reviews` and
  `timelineItems`, so a query asking only for `totalCommentsCount` is denied as well.
- `ship` and `answers` run `gh` as child processes (`tools/lib/sh.mjs`, `spawnSync`); the guard is
  a PreToolUse hook on the agent's shell tool and never sees those calls.

## Untested until merge

none
