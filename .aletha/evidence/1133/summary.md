## Summary

The ticket asked to connect the decision client's dispatch observer to the shared staging operation once, at the decision module's entry, and to make `aletha decide doctor` its first real caller. Explicit commands now get one reusable invocation that binds the work tree, policy and ticket before the first request and stages each request's token counts for `aletha usage record`, the only importer. On a ticket branch, a doctor probe now shows up in the ticket's usage file after `usage record`; off a ticket branch nothing is written. The workspace `decide`, help, opt-out and no-access paths write nothing.

## Changes

- New `invocation({ cwd, env, home?, ticket? })` in `packages/cli/src/decide/index.ts` returns `decide` plus an accounting status (`idle`, `staged`, `unattached`, `failed`). It binds once, at the first decision that would send, before its POST.
- Binding uses the work tree the command resolved, with the caller's `GIT_*` variables dropped, then the existing `bindAdvisoryUsage`. An explicit `ticket` that differs from the checked-out ticket leaves the calls unattached. Nothing is read from the request, the answer or the provider.
- A detached HEAD, an ordinary branch, a mismatched ticket or a missing policy are unattached: nothing is written and no later import can assign the call. The context is read once per invocation: a later checkout of a ticket branch, also while a reply is pending, neither moves a call nor attaches an unattached invocation.
- One staged call per POST: a batch of many questions is one call. Two identical requests from separate invocations get distinct IDs. Nothing of the accounting reaches the provider.
- `aletha decide doctor` uses the invocation. Its exit codes and output do not change. Only when staging fails does it add one stderr line, `decision model: usage not staged`, and it sends nothing again.
- The `decide-doctor` drive now runs on a ticket branch. It checks that off and no access create no usage and no request. It checks that a matched probe and an HTTP 503 are imported as measured and unknown calls. It also checks that an ordinary branch and a refused staging leave nothing to import.
- `docs/architecture/usage.md` gains "Explicit CLI callers (#1133)": how callers pass the work ticket, and how unattributed, unknown and post-cutoff usage differ. Sentences that said no command stages calls, or that metrics count sessions only, were corrected.

## After merge

none

## Risks and deviations

- The binding is computed at the first decision that would send, not at the start of the command. This keeps opt-out and no-access runs free of git reads. A caller that switches branches between its start and its first decision binds the newer branch. The doctor asks right away, so it is not affected.
- Binding maps a missing work tree or policy to `unattached`, and a file-system or OS refusal (an error with a `code`) to `failed`. Any other error, which would be a bug, is not caught. A throw while staging is discarded by the observer's caller and leaves the status `failed`.
- The vendored bundle `tools/vendor/aletha.mjs` is not promoted here (the ticket excludes promotion). This repo's own vendored `decide doctor` does not stage until a later promotion. Its `usage record` already imports staged calls.
- The proofs fix the branch creation date at 2021-01-01, so a call made at the real current time is always inside the recording window. Dispatch times come from the real clock.

## Untested until merge

none
