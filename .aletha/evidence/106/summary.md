## Summary

Ticket #106 asked for three things from #51: a stop hook that hashes the full gate report, tests for Stage 0's gate runner, and tests plus a new error type for the git helpers. Checked against `main` first: the stop hook's hash moved into the product (`packages/cli/src/hook/stop.ts`, `normalizeReport` in `packages/core/src/stop-guard.ts`) and already covers the full report with tests, and the error type had no reproducible failure, so the ticket was rewritten to the tests that were still missing. This PR adds only tests; no tool behaves differently.

## Changes

- New `tools/gate/run-report.test.mjs`: table tests of `parseArgs` in `tools/gate/run.mjs` (`--only a,b`, `--only=a,b`, spaces and empty entries, a repeated `--only`, unknown ids, a missing value, unknown flags and positional words) and of the report `runGate` renders from stub checks (`gate: GREEN`, two red checks in order, `fix:` lines only where a check has one, `(no output)`, ANSI and CRLF stripping, the 40-line excerpt cap).
- `tools/lib/git.test.mjs`: `changedFiles` lists both names of a committed, a staged and a work-tree rename; `currentBranch` returns `HEAD` on a detached head.

## After merge

none

## Risks and deviations

- The ticket was rewritten before `start`: item 1 (hash the full report) is done in the product and tested by `packages/core/src/stop-guard.test.ts` ("still blocks reports that differ only after line 60") and `packages/cli/src/hook/hook.test.ts` ("caps the report at 60 lines in the reason, but hashes all of it"); the vendored bundle carries the same code.
- Dropped: a `ToolError` with a `next` hint in `tools/lib/git.mjs`. `tools/ticket.mjs` already prints a `Refusal` as `ticket <cmd>: <cause>` and `next: <hint>`, and the ticket's own repro (`ticket.mjs coverage` outside a git repo) exits 0. A git failure inside a Stage 0 gate check still shows a stack trace in the gate report; nothing changed there.
- The rename test runs `changedFiles` with the machine's git config: where it sets `diff.renames=false`, the test would also pass without `--no-renames`. The Linux runner has no such config.

## Untested until merge

- The git tests create temp repos with the system `git`; they ran on macOS only. The Linux runner's `git` would run them in CI.
