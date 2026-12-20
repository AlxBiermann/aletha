## Summary

#1130 asked for a pure, opt-in read model that pairs the text of a human review thread start with the diff hunk it is attached to, without touching the metadata snapshot `aletha correct fetch` writes. The core entry now has screening queries and a strict schema 2 envelope around the unchanged schema 1 snapshot, with a reader that reapplies the policy's `branchPrefix` and the `--since` date. Nothing a user runs changes: no command, option or file uses it yet; #230 will.

## Changes

- `aletha correct fetch` sends the same three GraphQL queries, byte for byte, and its snapshot still holds no text and no login.
- New opt-in queries `CORRECTION_CONTEXT_PULLS_QUERY` and `CORRECTION_CONTEXT_THREADS_QUERY` also ask the first comment of each review thread for `body` and `diffHunk`, with the same paging.
- Text is kept only for submitted threads a human started on an agent pull request on or after `since`; a missing, null or blank body or hunk drops the text but keeps the signal.
- `parseCorrectionScreening` reads schema 1 and schema 2 and refuses, under the policy's `branchPrefix`, dangling, ambiguous, cross-PR, non-agent, non-human, early, repeated and unordered contexts by key path, never quoting text.
- `screeningCandidates` returns exactly the signals `collect --github` queues today, plus review candidates per pull request matched by link.
- `parseCorrectionSnapshot` still refuses a `body`, a `diffHunk`, a `login` and `schema: 2`.
- `docs/architecture/correction-github.md` describes schema 2 as a data contract; the `correct` and `correct-fetch` feature maps record the re-drive.

## After merge

none

## Risks and deviations

- The core entry `packages/core/src/index.ts` is close to its 400-line limit; the new module is exported with one `export *` line to stay under it.
- The reader refuses a whole schema 2 file when the policy's `branchPrefix` changed after it was collected, rather than dropping the affected contexts; #230's caller should fetch again then.

## Untested until merge

- The screening queries have never been sent to the real GitHub API; they are checked only against synthetic in-memory pages, as the ticket asks.
