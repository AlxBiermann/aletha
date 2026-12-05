## Summary

This repo now records the token usage of its own ticket sessions, so its cost tables get the tokens column. The counts are committed with each ticket's evidence, as the policy default says.

## Changes

- The vendored tool in `tools/vendor/aletha.mjs` is rebuilt, so the stop hook here records usage.
- The omp hook module sends the session file to the stop hook, next to the session id.
- Claude Code needs no change: its stop input already names the transcript and reaches the hook unchanged.
- The repo's own evidence checker accepts a `usage.jsonl` in an evidence folder. Unlike the product, it does not check the file's lines.
- The repo's own policy checker checks the `usage` setting (`"commit"` or `"local"`), with one accepted and one refused example shared with the product's tests.
- After a merge, `ship` first throws away the ticket's usage lines that were never committed, and nothing else, so it can still switch to `main` or remove the ticket's worktree.
- `docs/architecture/usage.md` says that this repo records and commits its counts, and how `ship` treats the uncommitted lines.

## After merge

- Every session that stops on a ticket branch appends a line to `.aletha/evidence/<N>/usage.jsonl`.
- A session started before the merge still runs the old omp hook module and sends no session file until it restarts.

## Risks and deviations

- Outside the ticket's Scope, at the reviewer's request: `tools/ticket/commands/ship-merge.mjs`, `tools/ticket/worktree.mjs` with its test `tools/ticket/worktree.test.mjs`, `tools/lib/evidence-bundle.mjs` (a `usagePath` helper) and the new test `tools/ticket/usage-tail.test.mjs`. Without them, every stop after `ship` would leave a changed `usage.jsonl` behind, and the second `ship` after your merge would keep the worktree, or fail to switch to `main` in the main checkout. The removal commands `ship` prints for a kept worktree now first discard that file's uncommitted lines, so they work by hand too.
- Also outside Scope: `.agents/skills/review-pr/references/checklist.md` item 13 now lists `usage.jsonl` among the files an evidence folder may hold.
- Usage lines written after the last commit before the merge are discarded at the finish. They could never reach the merged bundle anyway.

## Untested until merge

A real omp session: the test fakes omp's session manager and uses a fixture session file. Whether a real Claude Code stop records is covered by the product's own tests of #635, not by a live session here.
