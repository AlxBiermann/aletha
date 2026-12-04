## Summary

`aletha hook stop` now records the session's token usage at every stop on a ticket branch, whatever the gate's verdict (#256, owner decisions of 2026-12-04). It appends the session's totals per model to `.aletha/evidence/<N>/usage.jsonl`, which ships with the evidence; with `"usage": "local"` in `.aletha/policy.json` it writes `.aletha/.cache/usage/<N>.jsonl` instead (the owner's opt-out). Claude Code and omp are read; Cursor and Codex record nothing yet. This repo's own sessions start recording with #637 (promote and the omp extension).

## Changes

- `recordUsage` in `packages/cli/src/hook/usage.ts`, called by `stopHook`: reads the session file the stop input names (Claude Code `transcript_path`, omp `session_file`) with `sessionUsage` (#634) and appends one line in one write. No line when nothing changed since the session's last line, the session used no tokens, or the input names no file. A missing session file, a broken usage file or a write error records nothing and adds one stderr line; the verdict never changes.
- Policy key `usage`: `"commit"` (default) or `"local"`.
- The evidence bundle admits `usage.jsonl` (`packages/core/src/evidence.ts`), and `readBundle` refuses one that `parseUsageFile` refuses, naming each line (`usageFileIssues`).
- The omp module `aletha init` writes sends `session_file: ctx.sessionManager.getSessionFile()`.
- Tests: `packages/cli/src/hook/usage.test.ts`, core evidence and policy tests, and the planned omp module recording into a bundle (`hooks-plan.test.ts`). The `hook-stop` driver writes and re-reads a usage line; feature map `hook-stop` and `docs/architecture/usage.md` describe it.

## After merge

none

## Risks and deviations

- Only usage up to a session's last stop before `ship` reaches the merged bundle: a session stops after `ship` merged, so later lines stay uncommitted in the work tree, and a session that never stopped before `ship` records nothing in the PR. Follow-up #640 records before the final commit.
- Stage 0's evidence reader (`tools/lib/evidence-bundle.mjs`) still refuses `usage.jsonl`, and Stage 0's policy validator (`tools/lib/policy.mjs`) does not check the new `usage` key; both are protected and go with #637. Nothing in this repo writes a usage file before #637 promotes the bundle; a promote for another reason before then would let the stop hook write files that `proof-rules` refuses.
- The format is chosen by the stdin field (`transcript_path` Claude Code, `session_file` omp), not by `--harness`, because this repo's launcher forwards Claude Code's input as `--harness omp`.
- A Claude Code session records no cost: Claude Code writes its own cost line when the session ends, after the last stop.
- Files outside the ticket's Scope, added to the issue: `packages/core/src/session-usage.ts` (`usageFileIssues` lives there, as `evidence.ts` importing it made an import cycle), `packages/cli/src/evidence/bundle.ts`, `packages/cli/src/evidence/evidence.test.ts` (the stray-file message names `usage.jsonl`) and `packages/cli/src/init/hooks-plan.test.ts`.

## Untested until merge

- A live Claude Code or omp session recording through a hook outside the tests.
