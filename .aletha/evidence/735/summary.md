## Summary

The repository is public, so anyone can open an issue and rewrite its Goal and Scope after you label it Ready. Now `next`, `start` and the grooming pick take only an issue you or the agent App wrote. `next` skips any other issue with a `skip` line that names its author. `start` refuses it and tells you to file its text as a ticket of your own. A `main-red` issue that CI filed still starts.

## Changes

- `tools/ticket/github.mjs` gets `trustedAuthor(issue, logins)`. It compares logins without case and matches the App in both spellings (`app/<slug>` with `is_bot` in `gh` JSON, `<slug>[bot]` in REST). An issue without an author is never trusted. `trustedMainRed` now uses the same author reading.
- The trusted logins are the code owner and the acting identity: the App's bot under `identity.agent: "app"`, the ambient login under `shared` (built by `overlapAuthors`, as for `--allow-overlap` comments).
- `next` reads `author` with the open issues and skips a Ready ticket by anyone else with `skip #<N> <title>: written by @<login>, neither the code owner nor the agent App; the owner files its text as his own ticket`. Such a skip never leads to the `--allow-overlap` refusal.
- The grooming pick reads `author` too and skips a stranger's `needs-grooming` issue with the same line.
- `start <N>` refuses a stranger's issue right after the closed-issue check, before any change. The message is `#<N> was written by @<login>, neither the code owner @<owner> nor the agent App`, and the next step is to file its text with `node tools/ticket.mjs new <file.md>` in your own terminal and close #<N>. Under `shared` the message adds that the App's login is unknown there, so an App-written ticket is refused too.
- `docs/architecture/ticket-tracker.md` describes the author rule next to `trustedMainRed`.

## After merge

none

## Risks and deviations

- Scope widened by one file: `tools/ticket/commands/ship-merge.mjs`. Its private `ambientLogin` moved to `tools/ticket/github.mjs` so that `next`, `start` and `ship` share one copy. Its behaviour is unchanged.
- An open Ready or `needs-grooming` issue that someone else wrote (an external contributor, or an older ticket filed under another login) no longer starts. File its text again as your own ticket.

## Untested until merge

- The real author fields come from live `gh issue list`/`view` output. The tests use the documented `gh` JSON and REST shapes, not a live call.
