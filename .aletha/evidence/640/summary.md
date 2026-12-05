## Summary

Ticket sessions recorded their token usage only when they stopped, and a session stops only after `ship` has committed and merged, so the work after the last stop (or a whole session that never stopped) never reached the merged bundle. This adds `aletha usage record`: run in a ticket's work tree right before the last commit, it finds that work tree's Claude Code and omp sessions on disk and appends their current totals to the ticket's usage file, exactly as a stop would. This repo's `ship` does not call it yet: #655 and #656 do that (see "After merge").

## Changes

- New command `aletha usage record [--since <date-time>] [--allow-none]` (`packages/cli/src/usage/`), registered in `program.ts`.
- It reads the sessions that ran in the work tree's top level and began after the branch was created (its oldest reflog entry, or `--since`): Claude Code transcripts under `CLAUDE_CONFIG_DIR` or `~/.claude`, in the folder Claude Code names after the path (long names cut with its hash), confirmed by the transcript's own `cwd`; omp session files whose `session` header names the work tree.
- Each session is recorded by the stop hook's own `recordUsage`: same usage file, `"usage": "local"` respected, no new line when the totals are unchanged.
- No session found: a warning on stderr and exit 1, exit 0 with `--allow-none`. A file that vanished or cannot be read is skipped with a note on stderr.
- Exit 1 with one stderr line off a ticket branch, without a usable policy or reflog, or for a session that could not be recorded.
- `docs/architecture/usage.md` describes the command, which sessions it reads, its limits, and what now reaches the merged bundle.

## After merge

- #655 promotes the bundle (`pnpm promote`), so `tools/vendor/aletha.mjs` gets `aletha usage record`.
- #656 wires `ship` to run `node tools/vendor/aletha.mjs usage record` (with `--allow-none`) before the `chore(evidence): #<N>` commit.
- #657 covers subagent and orchestrator sessions, which neither `usage record` nor the stop hook records in this repo today.

## Risks and deviations

- Outside Scope, unavoidable: `packages/cli/src/hook/index.ts` re-exports `recordUsage` and `localUsagePath`, because the `cli-module-entry` boundary lets `usage/` reach `hook/` only through its `index.ts`; so the feature maps covering it, `hook-stop.md` and `hook-edit.md` in `.agents/skills/verify-aletha/features/`, changed too and both were driven again.
- `program.ts` gets an import line besides its one registration line.
- No feature map or driver covers `aletha usage record` yet: a new map would need a driver under `.agents/skills/verify-aletha/drivers/`, outside Scope.
- Subagent sessions are not recorded in this repo: a ticket subagent's omp session file sits in its parent session's folder with the main checkout as `cwd`, so `usage record` finds none, and its stop hook fires in the main checkout on `main`, which records nothing. Follow-up #657.
- In the main checkout a session that began before the branch is left out: the orchestrator's, as intended, but also a ticket session that ran `ticket.mjs start` itself; its usage reaches the bundle only through its stops. A reflog whose oldest entry comes after the branch's creation narrows the window the same way.
- The Claude Code folder name mirrors Claude Code 2.1.334 (cut at 200 characters plus its string hash); a later Claude Code that names folders differently would find none until this follows.

## Untested until merge

- The command against a real ship: `ship` does not run it until #655 and #656 land. It was run by hand in this worktree (0 sessions, with the warning: this ticket's session is a subagent stored under its parent's folder), and its discovery was checked against this machine's real session folders (3 Claude Code and 14 omp sessions of the main checkout since 2026-11-01).
