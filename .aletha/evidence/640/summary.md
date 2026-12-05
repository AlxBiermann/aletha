## Summary

Ticket sessions recorded their token usage only when they stopped, and a session stops only after `ship` has committed and merged, so the work after the last stop (or a whole session that never stopped) never reached the merged bundle. This adds `aletha usage record`: run in a ticket's work tree right before the last commit, it finds that work tree's Claude Code and omp sessions on disk and appends their current totals to the ticket's usage file, exactly as a stop would. This repo's `ship` does not call it yet (see "Risks and deviations").

## Changes

- New command `aletha usage record [--since <date-time>]` (`packages/cli/src/usage/`), registered in `program.ts`.
- It finds Claude Code transcripts in `~/.claude/projects/<work tree as folder name>/` and omp session files whose `session` header names the work tree as `cwd`, written since the branch was created (its reflog) or since `--since`.
- Each session is recorded by the stop hook's own `recordUsage`: same usage file, `"usage": "local"` respected, no new line when the totals are unchanged.
- Exit 1 with one stderr line off a ticket branch, without a usable policy or reflog, or for a session that could not be recorded; stdout says how many sessions were read into which file.
- `docs/architecture/usage.md` describes the command, which sessions it reads, its limits, and what now reaches the merged bundle.

## After merge

- Run `pnpm promote` so `tools/vendor/aletha.mjs` gets `aletha usage record`.
- File the follow-up ticket that makes `tools/ticket/commands/ship-evidence.mjs` run `node tools/vendor/aletha.mjs usage record` right before the `chore(evidence): #<N>` commit; until then this repo's merged bundles still miss the usage after the last stop.

## Risks and deviations

- Outside Scope, unavoidable: `packages/cli/src/hook/index.ts` re-exports `recordUsage` and `localUsagePath`, because the `cli-module-entry` boundary lets `usage/` reach `hook/` only through its `index.ts`; so the feature maps covering it, `hook-stop.md` and `hook-edit.md` in `.agents/skills/verify-aletha/features/`, changed too and both were driven again.
- `program.ts` gets an import line besides its one registration line.
- No feature map or driver covers `aletha usage record` yet: a new map would need a driver under `.agents/skills/verify-aletha/drivers/`, outside Scope.
- In the main checkout every session of that directory written in the window counts, also one that began earlier for other work or an orchestrator's; linked worktrees are not affected. Subagent session files (stored in a session's subfolder) are not read; they still record through the hook.
- The ticket's last requirement (uncommitted lines must not reach the next ticket's tree) is already met by #637's `discardUsageTail` in `ship`; nothing changed there.

## Untested until merge

- The command against a real ship: `ship` does not run it until the follow-up lands; it was only run by hand in this worktree (0 sessions: this ticket's session is a subagent stored under its parent's folder) and its discovery checked against this machine's real session folders.
