## Summary

When `start` begins a ticket, it prints a `Related:` block for every issue the ticket names under `## Related`. Until now it printed each related issue's title, whoever wrote that issue, so a stranger's text could reach the agent. Now `start` prints the title only when you or the agent App wrote the related issue. For any other issue it prints number, kind, state and board status, and names the author instead of the title.

## Changes

- `fetchRelated` in `tools/ticket/github.mjs` now also reads `author` for each related issue.
- `relatedStatusLines` in `tools/ticket/body.mjs` takes a second argument that says, for each related issue, whether its author is trusted. For a trusted issue the line stays as before, for example `  #36 (touches) Enforce cli module entries: open, Ready`.
- For an issue by @mallory the line reads `  #36 (touches): closed, Done, merged in <url> (title withheld: written by @mallory)`. An issue without an author reads `... (title withheld: written by an unknown author)`.
- `start` uses the trusted logins it already uses for the ticket itself (`trustedAuthor` from #735: the code owner and the acting identity), through `relatedStranger` in `tools/ticket/start-decision.mjs`, which the tests call too. The `touches` warning and the failed-lookup line stay as they are.

## After merge

none

## Risks and deviations

- Scope widened by one file after review: `tools/ticket/start-decision.mjs` holds `relatedStranger`, so `start` and its test share one trust check.
- Under the shared identity the App's login is not known, so a related issue the App wrote shows its author instead of its title. This is the same rule `start` already applies to the ticket itself.
- `## Blocked by` is unchanged: `start` and `next` name blockers by number and state only, never by title.

## Untested until merge

- The real `author` field comes from a live `gh issue view` call. The tests use the documented `gh` JSON shape (`{ login, is_bot }`, the App as `app/<slug>`), not a live call.
