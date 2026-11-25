## Summary

You asked that `ship` and `start` stop cancelling your auto-merge silently: on PR #306 you armed it three times and each re-ship by the agent cancelled it without a word. Now every cancellation prints one line that names the PR, who had armed it (you as code owner, the App, or another login), why this run cancels it, and what happens next. A run that finds nothing armed says nothing and makes no cancel call. When GitHub cannot be read, `ship` and `start` still cancel as before and say they could not tell whether auto-merge was armed. Nothing else changes: they still cancel at the same places.

## Changes

- `ship` on a PR from an earlier ship, `ship` on the human path, `ship` after a refusal, and `start` resuming a red or pending PR print, for example: `ship: cancelled auto-merge on PR #306, enabled by the code owner @AlxBiermann: every ship cancels it before re-checking the change, and arms it again only on a PR that may merge automatically; @AlxBiermann enables it again after approving the new head`.
- Before cancelling, the tools read the PR's auto-merge request once; with none armed there is no cancel call and no line (before, the human path called the cancel blindly on every ship).
- A failed read is read again every 15 s for 30 s, as other reads since #190; still unread, the cancel runs blind as before and the line says `could not tell whether auto-merge was armed`; that failed read never stops `ship` or `start`.
- `start` repeats a failed read of the auto-merge request with lines that start with `start:` (the shared retry line took the command name for this).
- The cancel code moved from `tools/ticket/github.mjs` to the new `tools/ticket/disarm.mjs`; the line is built in `tools/ticket/plan.mjs`; `docs/architecture.md` describes it.

## After merge

none

## Risks and deviations

- Scope grew before `start`: the cancel moved to a new module `tools/ticket/disarm.mjs` (with `tools/ticket/disarm.test.mjs` instead of the planned `tools/ticket/github.test.mjs`), because the retry helper of #190 lives in `tools/ticket/checks.mjs`, which imports `tools/ticket/github.mjs`; `tools/ticket/wait.mjs` got the command for its retry line; `docs/architecture.md` got one bullet. The ticket was tightened through the launcher before `start`.
- Every cancel site now costs one read of the PR more when something is armed, and one call fewer when nothing is.
- Who armed it is read from GitHub's `autoMergeRequest.enabledBy`; an App is recognised by `is_bot`, which gh prints for that field (checked on PR #306, armed by you: `is_bot: false`).

## Untested until merge

- The line against real GitHub: the tests drive a stub `gh`; the next re-ship of a PR you armed shows the real line.
- Linux CI does not run on this PR until 2026-12-01 (Actions minutes used up); the tests ran locally on macOS only.
