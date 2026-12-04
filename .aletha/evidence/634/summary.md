## Summary

First slice of the token part of cost per PR (#256, owner decisions of 2026-12-04): pure functions in `packages/core` read an agent session's token usage, per model, from the harness's own session file. Nothing records usage yet; #635 wires these into the stop hook, and #636 reports them in `metrics changes` and `metrics summary`.

## Changes

- `sessionUsage(harness, text)` in `packages/core/src/session-usage.ts`: per-model totals `{ model, input, output, cacheRead, cacheWrite, cost }`. Claude Code: the assistant lines' `message.usage`, each message id counted once (its last line), no cost; Claude Code's own `cost-state` line (counts and USD per model, side calls included) wins when no call follows it. omp: assistant messages and `model_usage` entries with omp's `usage.cost.total`; in a forked or moved file the entries copied from the parent session (older than its header) are left out. Calls without tokens and lines of another shape are skipped; only usage fields and model names are read.
- The usage file is append-only: `usageLine` writes a validated line `{ schema: 1, session, harness, at, models }`, and `parseUsageFile` reads the last line of each session (`UsageFileError` naming each bad line by number). Sessions of one ticket that stop at the same time cannot overwrite each other.
- `docs/architecture/usage.md` with the owner's decisions and the read rules; an index line in `docs/architecture.md`.

## After merge

none

## Risks and deviations

- Money: the owner allowed an optional price table; this slice uses only the cost each harness reports (omp per call, Claude Code's `cost-state`). A Claude Code session recorded at a stop usually has no cost yet, because Claude Code writes that line when the session ends.
- The ticket named `withSessionLine` (replace a session's line). The file is append-only instead, after the review found that concurrent stops would lose lines; #635's body now says so.
- The core package may not read files, so the sample session files sit inline in the test instead of under `fixtures/usage/`; #635 adds file fixtures for the CLI.
- Claude Code's transcript format is undocumented; the read rules follow transcripts on this machine. omp's follow `omp://session.md`.

## Untested until merge

none
