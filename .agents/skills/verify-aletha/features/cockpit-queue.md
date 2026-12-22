---
covers:
  - "packages/core/src/review-queue*"
  - "packages/core/src/cockpit-head.ts"
  - "packages/core/src/cockpit-checks.ts"
  - "packages/cli/src/cockpit/queue*"
  - "packages/cli/src/cockpit/repository.ts"
  - "packages/cli/src/cockpit/index.ts"
  - "fixtures/cockpit/scene.ts"
  - "fixtures/cockpit/gate.json"
last_verified: 2026-12-22
status: verified
---

# cockpit queue

## Sub-features

- `aletha cockpit queue [--open <file>] [--on <date>] [--format text|json]` prints the open pull
  requests that wait for a person, one line each: number, its place in the queue, why it waits, whether
  its evidence is enough for a judgement or what is missing, and its link. Offline.
- Reasons: a protected path, a path outside `agentPaths`, a level below 3, a path that never
  merges by itself (`NEVER_AUTO_MERGE`), a stranger's ticket, a
  requested change, answered by a new head or open at this one. A draft and a pull request that
  merges by itself or has an approval for this head are not listed.
- The evidence is judged at the head from git objects of the clone: transcripts, patterns, the change
  key, the frozen criteria and the independent review. A head the clone lacks is named with the
  `git fetch` that brings it, and is never judged on its evidence.
- Checks: the three `aletha/*` groups and what the base requires must be there and green; a missing or
  neutral one is named. A group without a row in the default branch's `.aletha/gate.json` is named with
  what to change in that file.
- A head that shares no history with the base is named with that reason; the others are judged as usual.
- Order: what holds up the main line, then what a reviewer can take, then what waits for its author;
  the oldest first.
- `--format json` prints `schema`, `repo`, `url`, `fetchedAt`, `on` and `items` with every missing point.
- Refused with exit 1: no or an invalid snapshot, one of another repository than the policy's, no
  valid policy on the default branch, a shallow clone, an impossible day.

## How to get to it (user POV)

`aletha cockpit fetch`, then `aletha cockpit queue`; run the `git fetch` line it ends with and ask
again to have every head compared.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs cockpit-queue` builds the clone of
`fixtures/cockpit/scene.ts`, with the change keys the real `aletha evidence run` records, and asserts
the whole output for 2026-12-21, three missing points of #12 in the JSON, and the refusal without a
snapshot.

## Gotchas

- The policy is read from `origin/<default branch>`, not from the work tree: a changed work-tree
  policy changes nothing until it is merged and fetched.
- When `origin/main` in the clone is older than the one a branch merged, its proofs read as stale; the
  `git fetch` line names the default branch too for that reason.
- `aletha cockpit serve` asks the same rule for its queue page and, over fresh data, before an approval.
