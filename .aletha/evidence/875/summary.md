## Summary

Ticket #875 asked for `aletha receipt check`, the command the coming gate check
`aletha/delos-receipt` (#881) will run. On a ticket branch it reads the Delos receipt and bundle
from `.delos/receipts/<N>.json` and `.delos/receipts/<N>.bundle.json`, and `board.repo` and the
pinned public keys from `refs/remotes/origin/main` (never from the branch). It then applies
Delos's rules in their order and prints one line: `receipt ok: …` with exit 0, or the first broken
rule with its fix and exit 1. Off a ticket branch and inside an evidence run it passes and says
why, the same as `aletha evidence check`.

## Changes

- New command `aletha receipt check [--min-isolation none|process|container|gvisor|microvm]`
  (default `none`) in `packages/cli/src/receipt/`.
- Files are size-checked before they are read: the receipt (16 384 bytes) and bundle (32 MiB) with
  `lstat` and then an open that does not follow symlinks, the policy and keys on the base ref with
  `git cat-file --batch-check`. A symlinked or oversize receipt is `receipt-invalid` and is never
  read. The command never fetches.
- The command first drops inherited git variables such as `GIT_DIR` and `GIT_WORK_TREE` from its
  environment (`gitEnv`). That way every git call, the branch and the change key included, judges
  the tree it runs in, even inside a git hook.
- Signatures are checked with `node:crypto` only, with no new dependency. Ed25519 and ECDSA P-256
  are supported; an ECDSA signature with a high `s` is refused.
- In GitHub Actions, a `GITHUB_REPOSITORY` that differs from the bundle's `repo` is red (`repo`).
- Delos's 34 cases and vectors (commit `b6b1596`) are copied unchanged into
  `fixtures/delos-receipt/`, and each case gets its expected verdict.
- `docs/architecture/delos-receipt.md` covers what the check reads and from where, the rule
  order, the trust anchors and the honest limits.

## After merge

none

## Risks and deviations

- I added four files to `## Scope` in the open. `packages/cli/src/evidence/index.ts` now
  re-exports `ticketBranch`, `judgeRoot`, `EvidenceFailure`, `EVIDENCE_RUN_ENV` and
  `branchChangeKey`, because `gate:boundaries` only lets other modules reach `evidence` through
  its entry. `packages/core/src/delos-receipt.ts`, its test and `packages/core/src/index.ts` gain
  three things. A file state `irregular` lets "not a regular file" be reported as such, not as
  oversize. The new `printable` escapes the branch name in the green line the way #873 escapes
  details. `ISOLATIONS` is exported for the option's choices.
- `judgeRoot` moved from `evidence/check.ts` to `evidence/repo.ts` without any change in behaviour.
- Locally an agent with a shell can move `refs/remotes/origin/main` to a commit that holds its own
  key. The pin only holds in CI, as #585 accepted and the new doc says.

## Untested until merge

none
