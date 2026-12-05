## Summary

This repo now records the token usage of its own ticket sessions, so its cost tables get the tokens column. The counts are committed with each ticket's evidence, as the policy default says.

## Changes

- The vendored tool in `tools/vendor/aletha.mjs` is rebuilt, so the stop hook here records usage.
- The omp hook module sends the session file to the stop hook, next to the session id.
- Claude Code needs no change: its stop input already names the transcript and reaches the hook unchanged.
- The repo's own evidence checker accepts a `usage.jsonl` in an evidence folder, as the product does.
- The repo's own policy checker checks the `usage` setting (`"commit"` or `"local"`), with one accepted and one refused example shared with the product's tests.
- `docs/architecture/usage.md` says that this repo records and commits its counts.

## After merge

- Every session that stops on a ticket branch appends a line to `.aletha/evidence/<N>/usage.jsonl`.
- A session started before the merge still runs the old omp hook module and sends no session file until it restarts.

## Risks and deviations

none

## Untested until merge

A real omp session: the test fakes omp's session manager and uses a fixture session file. Whether a real Claude Code stop records is covered by the product's own tests of #635, not by a live session here.
