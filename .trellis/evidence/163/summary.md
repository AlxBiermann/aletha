## Summary

The ticket asked for one git worktree per ticket, so two agents can work two tickets on this machine at the same time without sharing files, while your own checkout stays on `main` and clean. After this change, `node tools/ticket.mjs start 201 --worktree` (run in your checkout) creates `~/Develop/trellis-worktrees/201` beside it, installs its dependencies, starts the ticket there and prints the command that opens the agent's session in that folder. `ship` now finishes inside such a folder: it no longer tries to switch to `main`, and after a merge it removes the folder and its branch itself. How many tickets may run at once is still decided by `wip.maxInProgress`, which stays at 1.

## Changes

- `start <N> --worktree` puts ticket N in its own worktree under `trellis-worktrees/N` beside your checkout, installs dependencies there (`pnpm install --frozen-lockfile --prefer-offline`), runs that worktree's own `start`, and prints `worktree:` and a `next:` line with the session command; run again, it resumes the same worktree.
- `start` (with or without `--worktree`) refuses, before any network call, a ticket whose branch is already checked out in another worktree, and names the folder; `start --worktree` also refuses a target folder that belongs to something else.
- If installing or starting fails, `start --worktree` removes the worktree it just created, so the next run starts clean; it never force-removes anything.
- `ship` in a worktree never runs `git checkout main`. After `merged:` it removes the worktree and its local branch as its last step, but only a clean, unlocked one; otherwise it names the folder and prints the commands to remove it.
- On the human-merge path the worktree stays, and `ship` prints where it is and how to remove it after you merged: run `node tools/ticket.mjs ship` there once more, or the printed `git worktree remove` command.
- `block <N>` writes its "blocked" marker into the ticket's worktree, where that session's stop hook looks for it.
- `cmdShip` in `tools/ticket.mjs` is split into one function per step without changing what it does, so the touched code meets the size and complexity limits; the ratchet baseline went down by three.
- `AGENTS.md`, the `work-ticket` skill and `docs/architecture.md` ("Worktrees") describe the new flow.

## After merge

- Bring your own checkout up to date so it has the new `--worktree` flag (nothing pulls your local `main` for you): `git -C ~/Develop/trellis pull --ff-only`
- Optional, only if you want two agents working at the same time: in `.trellis/policy.json` set `"wip": { "maxInProgress": 2 }` and change "one ticket in progress repo-wide" in `AGENTS.md` (Working a ticket, and the last row of the rules table) to match; both files are protected, so this is a PR you merge. Until #158 and #160 land, nothing stops two parallel tickets from changing the same files.

## Risks and deviations

- I tightened the ticket before starting: the earlier design had `start --worktree` delete the worktrees of other, closed tickets. I dropped that, because one ticket's `start` would delete another ticket's folder and branch; running `ship` again in the worktree after you merged does the cleanup instead.
- `start --worktree` creates the worktree without a branch and lets the worktree's own `start` check out or create the branch, so both ways of starting pick the branch the same way.
- Your local `main` is never updated by a ticket in a worktree; new work branches from the freshly fetched `origin/main`, so a stale local `main` does no harm, but your checkout's tools stay old until you pull.
- When `ship` removes the worktree after a merge, the agent session that ran it is left in a deleted folder: its stop hook no longer runs, and in Claude Code its command guard neither. `ship` says so and tells it to end; new work starts in a new session from your checkout.
- After `awaiting human merge` in a worktree, that worktree stays on the ticket branch, so a session that keeps running there runs the gate each time it stops (up to 150 s), where your checkout used to switch back to `main`.
- Safe parallel work still lacks: overlap-aware `next` and `start` (#158, #160), `ship` catching up when `main` moves during its wait (#157), and separating sessions from each other and from your login on one machine (#132).

## Untested until merge

- A full `start --worktree`, `ship`, merge cycle against GitHub, with the board status and the worktree removed at the end. Tested only against a stub `gh` in local temporary repositories: `start --worktree`, and `ship`'s finish after a merge (marks Done, removes the worktree, keeps a locked one); `ship`'s human-merge path in a worktree only through its plan and message functions.
- A Claude Code and an omp session started inside a worktree, with their stop hooks firing there.
