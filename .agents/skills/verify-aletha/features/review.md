---
covers:
  - "packages/core/src/review*"
  - "packages/cli/src/review/**"
last_verified: 2026-12-22
status: verified
---

# Independent review

## Sub-features

- `aletha review hash` prints the evidence change key against the policy base. An empty change
  exits 1 with `nothing to review`.
- `aletha review check` prints `review ok: not required` off a task branch and for Markdown-only
  changes. Otherwise a valid, current review beside the proofs is required. The success line
  names the verdict, reviewer and finding count. The static built-in `aletha/review` requires it
  or the not-required line, and exit 0.

## How to get to it (user POV)

Commit the change, note `aletha review hash` and follow `review-task` for an independent review.
Record it as `review.json` beside the task's proofs and run `aletha review check`.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs review` uses the policy fixture
`policy/cases/valid/tracker-local-without-board.json` in a temporary Git repository. It checks
both exemptions, the empty-diff refusal, a missing record under the gate, equality with a real
proof's change key, an unresolved blocker, a current record and the static gate before and after
a new commit. The `task` drive covers the same gate row with a separate local folder.

## Gotchas

- A record may hold `rounds` (#1257): `kind` (`one-pass`, `two-pass`, `delta`), `commit` and
  `changedHash` of each review round, oldest first, ending with the record's own `changedHash`.
  `check` refuses a malformed list and never asks for one; `fixtures/review/cases.json` holds the
  cases.
- Record `changedHash`, not the proof field name `changeHash` or a commit ID. A stale record
  requires another review, not just another hash. A `changes-requested` verdict can pass when
  each blocker and major finding has a resolution.
- `packages/core/src/review-queue.ts` (#1229) is the cockpit's review queue (map `cockpit-queue.md`),
  not the review record: only its name matches this map. A change
  there drifts it and changes nothing here.
