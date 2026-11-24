## Summary

Most review findings are fixed on the ticket's branch before the squash merge, so no commit of `main` ever held the mistake, and `trellis correct propose` could not prove such a class: it only accepted a commit on `HEAD`'s history. A proposal can now cite the branch commit the review saw, as `"pullRequest": { "number": <n>, "bundle": "<path>" }`, with a git bundle of the pull request's commits committed next to it. `propose` reads that bundle into a temporary repository (never into this one), checks offline that the commit belongs to the pull request and that `main` holds its squash merge, runs the check as before, and prints the two commands you compare before you merge such a proposal. A proposal without `pullRequest` behaves exactly as before.

## Changes

- New optional `failsAt.pullRequest` in the proposal schema; `number` must be a positive whole number, `bundle` a path; `0`, `-1`, `1.5`, `"7"`, a blank or missing bundle and unknown keys are refused with the key path.
- The bundle path follows the rules of `check.files` (inside the repository, not through a symlink, not under `.git`, a regular file, not git-ignored) and is at most 1 MiB.
- `propose` reads the bundle with `git bundle verify` and `git bundle unbundle` into a temporary bare repository that borrows this repository's objects read-only; this repository's objects and refs stay unchanged (checked in the tests, the driver and proof P1).
- It refuses a bundle that does not verify or lacks `refs/pull/<n>/head`, a commit outside that ref, a commit already on `HEAD`, a commit without shared history, a missing squash merge `… (#<n>)` on `HEAD`, and a squash merge that does not close the review record's ticket.
- An accepted pull request commit prints `merged as <squash>, from <bundle> (head <sha>)` and the two lines `compare: git bundle list-heads <bundle> refs/pull/<n>/head` and `compare: git ls-remote origin refs/pull/<n>/head`.
- The walk-through proposal `detector-misses-equivalent-form.json` now cites `59ccd5a` of PR #100 from the new `fixtures/corrections/walkthrough/pr-100.bundle` (49,146 bytes) and is valid: fails there with exit 1, passes on the working tree.
- Docs: `docs/architecture/correction-loop.md`, the `correct` skill's `references/proposals.md` (how to make the bundle, what the owner compares), the `correct-propose` and `correct` feature maps, and two new driver cases.

## After merge

none

## Risks and deviations

- The ticket was tightened before `start`: the bundle path is part of the proposal and `propose` reads the bundle itself, instead of expecting `refs/pull/<n>/head` fetched into the repository first; proofs P1, P2, P3 and P5 were written for that.
- What the offline checks cannot prove: a bundle is content the proposer supplies, so a commit that was never on GitHub passes them all. Before merging a proposal that cites a pull request commit, run both `compare:` lines it prints; they must name the same commit. For the fixture: `git bundle list-heads fixtures/corrections/walkthrough/pr-100.bundle refs/pull/100/head` and `git ls-remote origin refs/pull/100/head` must both print `93bc2baaa07fc4166d9493522bc95e0f35556241`. I checked the head against `gh api repos/AlxBiermann/trellis/pulls/100` (`head.sha`), not with `git ls-remote`.
- The fixture bundle was built from objects already in the local object store, in a temporary bare repository that borrowed them read-only (no fetch); `git bundle create` wrote it straight into the worktree because a binary file cannot be written with the edit tools. Rebuild: `t=$(mktemp -d); git init -q --bare "$t"; git -C "$t" fetch -q https://github.com/AlxBiermann/trellis.git main:base refs/pull/100/head:refs/pull/100/head; git -C "$t" bundle create "$PWD/fixtures/corrections/walkthrough/pr-100.bundle" refs/pull/100/head ^base; rm -rf "$t"` (checked offline: same head `93bc2ba` and same prerequisite `4eec6e1`; the byte size varies with git's packing).
- A bundle path with a control character (a line break would split the `compare:` lines) is refused; `git` in the temporary repository ignores the user's and system's git config.
- The `correct` feature map covers `packages/cli/src/correct/**`, so it changed too (one sentence) and was driven again; it was added to the ticket's Scope after `start`.
- `propose --no-run` on a pull request commit still reads the bundle into a temporary directory, removed again. A SIGTERM that arrives during that synchronous read, or before a refusal, is dropped (the temp directory still goes, but `propose` exits 0 or 1 instead of by the signal); the fix needs an event-loop yield the ratchet's timer rule forbids, or an async git runner: follow-up #417.

## Untested until merge

- The proofs and tests on the Linux runner (`gate-exec`): git's wording for a bundle that does not verify differs between versions, so the tests match only its stable part; the runner's git must know `rev-parse --path-format=absolute` (git 2.31 or later).
