## Summary

Ticket #911 asked why `rerun-cases.test.ts` once failed in CI with ENOENT on a temp
`.git/objects` while it copied a scratch repository, and for a fix of the cause. The cause is git,
not the CLI: after every commit and merge, git starts `git maintenance run --auto --detach`, which
creates `.git/objects/maintenance.lock`, detaches, and removes the lock after the commit has
returned. When the test copied the repository in that moment, the copy listed the lock and then
found it gone. The test's scratch repositories now turn automatic maintenance off, so no git
process is left running when they are copied.

## Changes

- `rerun-cases.test.ts` sets `gc.auto 0` and `maintenance.auto false` in the template repository
  that every case copies, as `level.test.ts`, `correct.test.ts` and the `metrics` tests already do.
- The `evidence` feature map (`.agents/skills/verify-aletha/features/evidence.md`) says so; the
  feature was driven again.

## After merge

none

## Risks and deviations

- Scope changed in the open: the feature map joined it (it covers the test file), and
  `packages/cli/src/testing/**` left it (`runCli` is not involved).
- P1's command was open in the frozen criteria; the issue now names it (changed in the open, intent
  kept). The condition: a `git` first on `PATH` that adds a background maintenance task due on
  every run (`maintenance.commit-graph.auto=-1`, `maintenance.gc.enabled=false`) and a config hook
  for `pre-auto-gc` that runs `sleep 0.0N` (N from bash's `$RANDOM`, 0 to 9) and then skips the
  work. With git 2.56 the detached maintenance runs that hook while it holds the lock, so the lock
  outlives each commit by that sleep. The `$` is escaped so that bash, not git's `/bin/sh` (dash
  on Ubuntu, which has no `RANDOM`), expands it.
- P1 has no rejecting case: it shows that the fix holds under the widened window, not that the
  window fails without it. The failure before the fix was reproduced only in a Docker container
  with CI's versions, `node:24.22.3-alpine` with git 2.56.1 from Alpine edge
  (`apk add git bash --repository=https://dl-cdn.alpinelinux.org/alpine/edge/main`), on a copy of
  this branch's tree before the fix with `pnpm install --frozen-lockfile --ignore-scripts`, running
  P1's command there (its `/bin/sh` is BusyBox, which has `RANDOM`, so the sleep varied before
  the escape too): each of four batches of 20 runs failed within its first three runs, with
  CI's message `ENOENT, No such file or directory '/tmp/aletha-rerun-case-…/.git/objects'`. With
  the fix, 60 of 60 runs passed there. Node's `cpSync` names the folder being filled when an entry
  it listed is gone, which is why the message names `.git/objects` and not the lock.
- On macOS with Apple's git 2.54 the hook does not run in the detached phase, so there the lock
  is not held longer; the captured P1 is from this Mac, and CI runs it again with git 2.56.1.
- Without the waiting hook, 42 runs did not fail: 21 on the Mac, three at a time, and 21 (15 in the
  container, 6 on the Mac) with the background tasks alone. The window is about a millisecond.
- Other test files copy a scratch repository after a commit without turning maintenance off (for
  example `tools/evidence.test.mjs`, `hook/untouched.test.ts`, `usage/record.test.ts`); they can
  fail the same way and are outside this ticket's Scope.

## Untested until merge

none
