## Summary

The Claude Code and omp stop hooks now get their verdict from the product: `tools/hooks/stop.mjs` no longer runs Stage 0's gate itself but launches `node tools/vendor/trellis.mjs hook stop`, which runs every row of `.trellis/gate.json` (Stage 0's checks, one row each) within 150 s. The five decisions an agent sees are the same as before (off a ticket branch, a `blocked-<N>` marker and a green gate let the session end; a red gate holds it with the report and `node tools/ticket.mjs ship` / `block <N>` as next step; the same red report twice in continuations lets it go), in the same JSON shapes for both harnesses. `pnpm gate`, pre-push and CI stay Stage 0.

## Changes

- `tools/hooks/stop.mjs` is a launcher: it runs the vendored `trellis hook stop` in its own checkout (so a worktree session judges the worktree), passes the harness's stdin in and the verdict out unchanged, and keeps no gate logic.
- A missing or broken bundle no longer lets a session end silently: the first stop is held with the cause and `git checkout origin/main -- tools/vendor/trellis.mjs`; the next stop goes through, so nothing traps a session.
- The omp extension sends its `session_id` (the loop guard counts per session, as for Claude Code), keeps the advisory `{ continue: true, additionalContext }` return, and holds a fresh stop when the launcher gives no verdict; it has its first test (`tools/hooks/omp-extension.test.mjs`).
- The loop guard is the product's: `.trellis/.cache/stop-state.json` per worktree instead of `stop-last`, the full report hashed instead of the 60-line excerpt, at most 8 blocks in a row.
- A gate that runs out of its 150 s now reports the checks that ran, the one that timed out and the ones not run; Stage 0's hook reported only `gate: timed out after 150 s`.
- `AGENTS.md`: the stop-gate row names `hook:stop` `.trellis/gate.json` `tools/vendor/trellis.mjs`, and `pnpm gate` is described as "the same checks" in the stop hook instead of "the same command".
- The bundle is re-promoted for two comment lines in `packages/cli/src/hook/reason.ts`; it brings no other CLI change (`git diff` of `tools/vendor/trellis.mjs` is those two lines).
- `docs/architecture.md`, the `hook-stop` feature map, `.trellis/baseline.json` (one count lowered) and a comment in `tools/gate/gate-json.test.mjs` follow.

## After merge

none

## Risks and deviations

- Deviation from the first version of the ticket, changed before `start`: `tools/hooks/stop.mjs` stays as the harness entry instead of being deleted, so `hook:stop` stays a real enforcer under #107 (a path token would only check that the files exist) and the fail-closed handling lives in one place. `.claude/settings.json` is therefore unchanged.
- Time: measured on 2026-11-23 on a ticket-branch copy of this repo, two runs each, the whole hook took 77 s and 100 s with Stage 0 and 87 s and 113 s with the product (load average 2 to 11), about 13 % more; presumably because the product starts one Stage 0 process per check (not measured separately). While the load average rose to 65, both used the full 150 s; Stage 0's report then held no check result, the product's showed `format`, `lint` and `typecheck` green and the rest timed out or not run. The budget question under parallel gates stays #209.
- A broken `.trellis/gate.json` blocks with the product's refusal (`gate: no config at .trellis/gate.json; create it or pass --config`, or the invalid key) and the product's default next step, since the config's own `stop.next` cannot be read then.
- `AGENTS.md`'s Commands row for `pnpm gate` was not named in the ticket's Scope line for that file; it changed because it said the stop hook runs the same command.

## Untested until merge

- A live Claude Code and omp session ending on the new hook: no harness runs in CI. Both entries were driven here as the harnesses call them (the command from `.claude/settings.json` with stdin JSON; the extension's handlers on a fake `pi`). Your first session on a ticket branch with a red gate after the merge shows it.
