## Summary

The repository is public, so anyone can open an issue and rewrite its Goal and Scope after you label it Ready. Now `next`, `start` and the grooming pick take only an issue you or the agent App wrote. `next` skips any other issue with a `skip` line that names its author. `start` refuses it and tells you to file its text as a ticket of your own. A `main-red` issue that CI filed still starts.

## Changes

- `tools/ticket/github.mjs` gets `trustedAuthor(issue, logins)`. It compares logins without case and matches the App in both spellings (`app/trellis-ai-workflow-agent` with `is_bot` in `gh` JSON, `trellis-ai-workflow-agent[bot]` in REST). An issue without an author is never trusted. `trustedMainRed` now uses the same author reading.
- The trusted logins are the code owner and the acting identity: the App's bot under `identity.agent: "app"`, the ambient login under `shared` (built by `overlapAuthors`, as for `--allow-overlap` comments).
- `next` reads `author` with the open issues and skips a Ready ticket by anyone else. For issue #12 by @stranger it prints `skip #12 Fix x: written by @stranger, neither the code owner nor the agent App; the owner files its text as his own ticket`. Such a skip never leads to the `--allow-overlap` refusal.
- The grooming pick reads `author` too and skips a stranger's `needs-grooming` issue with the same line.
- `start 12` refuses that issue right after the closed-issue check, before any change: `#12 was written by @stranger, neither the code owner @AlxBiermann nor the agent App`. The next step it names: file the text with `node tools/ticket.mjs new` in your own terminal, then shut the stranger's issue. Under `shared` the message adds that the App's login is unknown there, so an App-written ticket is refused too.
- `docs/architecture/ticket-tracker.md` describes the author rule next to `trustedMainRed`.

## After merge

none

## Risks and deviations

- Scope widened by one file: `tools/ticket/commands/ship-merge.mjs`. Its private `ambientLogin` moved to `tools/ticket/github.mjs` so that `next`, `start` and `ship` share one copy. Its behaviour is unchanged.
- An open Ready or `needs-grooming` issue that someone else wrote (an external contributor, or an older ticket filed under another login) no longer starts. File its text again as your own ticket.

## Untested until merge

- The real author fields come from live `gh issue list`/`view` output. The tests use the documented `gh` JSON and REST shapes, not a live call.
