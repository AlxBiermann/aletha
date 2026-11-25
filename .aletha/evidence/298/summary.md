## Summary

The correction loop now takes its signals from GitHub as well. `trellis correct collect --since <date> --github <snapshot>` reads the file `trellis correct fetch` writes and adds three kinds of `unclassified` queue entries next to the reverts, workaround comments and review findings it already collects: an agent pull request closed without merge, a human's review requesting changes on an agent pull request, and a review thread a human started on one. Each entry links to GitHub and holds no comment text and no login. On this repository today it adds nothing: the two closed pull requests are `smoke/` probes, and no review requested changes.

## Changes

- New option `--github <snapshot>` on `trellis correct collect`; it works offline on a snapshot from `trellis correct fetch` (default `.trellis/.cache/corrections/github.json`).
- An agent pull request is one whose branch starts with `branchPrefix` from `.trellis/policy.json` (`agent/` here); every other pull request, such as the `smoke/` probes, gives nothing.
- Entries: `closed agent PR: #<n> (<branch>) closed without merge` (link to the pull request), `changes requested: on agent PR #<n>` (link to the review), `review comment: on agent PR #<n> at <file>:<line>` (link to the thread's first comment), each dated by its UTC day and kept from `--since` on.
- Bots, the pull request's own author, deleted accounts, approvals, plain comments and dismissed reviews give nothing.
- Refused before anything is read from git history and with nothing written: a missing or invalid snapshot (each problem named by its key path), a snapshot of another repository than `origin`, a `--since` earlier than the snapshot's, and a missing or invalid policy.
- The queue is written once per run, through a temporary file renamed over it; a second run adds nothing.
- Without `--github` the command prints exactly what it printed before.
- The triage guide (`.agents/skills/correct/references/triage.md`) explains how to read a GitHub entry (open the link) and to classify one line of a rejected pull request and dismiss its duplicates.

## After merge

none

## Risks and deviations

- Decided without asking: a snapshot taken without a GitHub `origin` remote is accepted, and its first output line says `not compared`, as `metrics --github` does.
- The snapshot cannot tell whether a review thread was resolved or outdated, so every thread a human started counts; triage decides.
- With `--github` the output starts with a `github snapshot: <repo> from <since>, fetched <time>` line, which the ticket text added while it was tightened before start.
- `add` now also writes through a temporary file renamed over the queue (the shared write path); its output did not change. A symlinked queue is written at its target, which keeps its permission bits. A line another process appends to the same queue while a command runs can be lost; before, `add` and `collect` appended.

## Untested until merge

- A real snapshot of this repository: proofs use the fixture `fixtures/corrections/github/snapshot.json`, since agents here have no token to run `trellis correct fetch`.
