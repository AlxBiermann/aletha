## Summary

The ticket asked that agents read issue and pull-request comments only through
`node tools/ticket.mjs answers <N>`, which prints the code owner's comments and nothing else. The
command guard now denies the `gh`, curl and wget forms that read comments, reviews or the timeline,
also behind the wrappers it already sees through, and its reason names `ticket.mjs answers`.
Writing a comment and reading a ticket's body stay allowed. Like the rest of the guard it sees
only the command line: a script or another program that calls the API is not checked.

## Changes

- `gh issue view` and `gh pr view` with `-c` or `--comments` are denied.
- `gh issue|pr view|list|status` with a `--json` field list holding `comments`, `reviews` or
  `latestReviews` (`--json a,b` or `--json=a,b`) is denied.
- `gh api`, curl and wget on a comment, review or timeline path (`issues/comments`,
  `issues/<n>/comments`, `issues/<n>/timeline`, `pulls/comments`, `pulls/<n>/comments`,
  `pulls/<n>/reviews`, and the commit comments `repos/<o>/<r>/comments`,
  `commits/<sha>/comments`), with or without host, leading slash or query, are denied, for any
  method.
- A `gh api` GraphQL call (`graphql`, `/graphql`, `graphql/`, with host, GHES's `api/graphql`) is
  denied when its query names `comments`, `reviews` or `timelineItems`, or comes from a file
  (`-F query=@file`, `--input`).
- A `gh api` endpoint or GraphQL query the shell still expands (a variable, a command
  substitution, a brace list) is denied: the guard cannot read it.
- The deny reason names `node tools/ticket.mjs answers <N>` and `gh issue view <N> --json body`.
- `AGENTS.md` gets the rule row, enforced by `hook:command-guard`;
  `docs/architecture/harness-guard.md` lists the new denial.
- The settings-endpoint check and the API-merge pattern moved from `command-guard.mjs` into
  `command-guard-rules.mjs`, unchanged in behaviour, so the guard file stays at its ratchet
  baseline.

## After merge

none

## Risks and deviations

- Beyond the ticket's list: `gh api graphql --input <file>`, `gh api` endpoints and GraphQL
  queries the shell expands, curl and wget, and commit comments are denied too. A `gh api` call
  with a variable in its endpoint (`gh api "repos/o/r/pulls/$N"`) is denied even when it reads no
  comments; write the number out.
- A GraphQL query is matched case-insensitively on the substrings `comments`, `reviews` and
  `timelineItems`, so a query asking only for `totalCommentsCount` is denied as well.
- curl and wget are checked on paths only: a GraphQL query sent with `curl -d` is not read.
- `ship` and `answers` run `gh` as child processes (`tools/lib/sh.mjs`, `spawnSync`); the guard is
  a PreToolUse hook on the agent's shell tool and never sees those calls.

## Untested until merge

none
