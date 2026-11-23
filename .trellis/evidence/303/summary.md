## Summary

The test suite spends most of its time starting processes, above all the CLI from its TypeScript sources. This change gives vitest's workers, and every process a test starts with its own environment, Node's compile cache: Node keeps the compiled code of each module in a directory under the OS temp dir and reuses it on the next start. Nothing outside the tests changes, and no test result depends on the cache.

## Changes

- `vitest.config.ts` sets `NODE_COMPILE_CACHE` for the tests to `trellis-node-compile-cache` under the OS temp dir (`/tmp` on the runner, `$TMPDIR` on macOS); nothing is written into the repository.
- A new test shows that the variable reaches the tests and a spawned Node child, and that a TypeScript child prints the same with a missing, warm, stale (source changed) and damaged cache (entry data corrupted behind an intact header, and entries cut short).
- `docs/architecture.md`, "`gate-exec` time", explains the cache, why worktrees can share it, which helpers pass it on, and the measured effect.
- Measured locally (10-core arm64, load 3 to 12): one start of `node packages/cli/src/bin.ts policy check` takes 209 ms without the cache and 119 ms warm; the CLI tests of `map`, `ratchet`, `correct`, `evidence` and `hook` (249 tests, two workers) took 32.0 and 32.6 s without it and 21.3 and 26.6 s with it; tools tests whose children are plain `.mjs` files showed no measurable change.
- In CI (`gate-exec`, one vitest worker as on `main` today, before #281 gives it two): the `test` check took 156.2 and 205.1 s on this PR's first two runs (45204068232, 45205338963), against 237.8 to 356.6 s (median 318.8 s) on the ten pull-request runs before it with one worker (45195952047 to 45203149144; the two-worker runs of #281 left out): 36 and 51 % less than the median, and both below the fastest of the ten. The runner's own spread is large, so the exact share is uncertain, but the gain is clear.

## After merge

none

## Risks and deviations

- Shared directory, per-checkout entries: all worktrees use the same `trellis-node-compile-cache` directory. Node keys each entry by the module's absolute URL and checks it against a hash of the source and of the entry; it writes through a temporary file and a rename. Two worktrees running tests at once therefore never use or damage each other's entries.
- A few helpers build a child's environment from scratch (for example the `review.mjs hash` call in `tools/evidence.test.mjs`, and some launcher and token tests); those children start without the cache, as the ticket accepts.
- The proof P4 deletes and then deliberately damages the shared cache directory; a test run in another worktree at that moment only recompiles.
- Before `start` the ticket was tightened: P2 also checks missing, warm, stale and damaged caches, a new P4 runs a CLI test file cold, warm and with a damaged cache and expects the same pass count, and the static gate moved to P5.
- The cache entries are code Node runs. On a Linux machine shared with untrusted users, `/tmp` is writable by everyone, so set `TMPDIR` to a private directory there; macOS's `$TMPDIR` is per user and the CI runner is thrown away after each job. The docs say so.
- Proof criteria changed after `start` (review finding): P4 now also checks that the cache holds the entry for `packages/cli/src/bin.ts`, which only the CLI processes the test spawns load, because vitest's own workers write entries too and the entry count alone did not show that the children inherit the variable.
- The CI numbers come from this PR's own runs while it was open, so they were added after the first two runs and reviewed in a later round.

## Untested until merge

none
