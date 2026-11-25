## Summary

The product's only GitHub client moved out of `trellis metrics fetch` into its own CLI module, `packages/cli/src/github/`, so the next L-1 command (`trellis correct fetch`, #295) can use the same network boundary instead of copying it. Nothing changes for someone running `trellis metrics fetch`: it sends the same requests and prints the same lines. The three metrics drivers print byte-identical transcripts before and after the move.

## Changes

- New module `packages/cli/src/github/`: the GitHub client (`GithubApi`), its error class (`GithubFailure`), the rate-limit signal (`RateLimited`) and the token lookup (`githubToken`: `GITHUB_TOKEN`, else `GH_TOKEN`).
- The command name in messages, the user agent and the access text are now settings the caller passes; `metrics fetch` passes `metrics fetch`, `trellis-metrics-fetch` and its access text.
- `packages/cli/src/metrics/github-api.ts` is gone; `metrics fetch` uses the new module through its entry file.
- New unit tests for the client on its own (`packages/cli/src/github/client.test.ts`): token lookup, the caller's user agent and messages, cross-origin redirect and next page refused, at most 3 same-origin redirects of a GET and none of a POST, no retry on a rate limit, a response that lacks fields.
- `docs/architecture.md` says network code lives only in `cli/src/github`; the `metrics-fetch` feature map covers the new module.

## After merge

none

## Risks and deviations

- Byte-identity: the drivers `metrics-fetch`, `metrics-changes` and `metrics-summary` were run in this worktree before any change (equal to `origin/main` 485ad07) and after the move; the outputs are identical (sha256 `99a10129…`, `d45d8dd0…`, `555754fb…`). The first run after the move caught one difference (the indented field lines of a "lacks the expected fields" refusal got the command prefix); it was fixed and has its own unit test now.
- The existing dependency rule `cli-module-entry` already covers the new module: importing `../github/client.ts` from `metrics` fails `gate:boundaries` (checked in a scratch copy). No rule change.
- Redaction of the token in printed errors stays with the caller (`metrics fetch` prints `***`); the module does not print anything itself.

## Untested until merge

none
