## Summary

Until now every merge to `main` made the proofs of every other open PR stale, because a proof was tied to a hash of the whole repository. Now a proof is tied only to the files its PR changes: a merge of `main` that touches none of them, including GitHub's "Update branch" button, leaves the proofs and the review green. When `main` changes a file the PR also changes, the proofs and the review still go stale and the agent ships again. Every proof is still re-run by CI (`gate-exec`) on the exact code that merges.

## Changes

- A proof run records `changeHash`, the hash of the files the branch changes; the `evidence` check compares only that and no longer the whole-tree `sourceHash`.
- The review record's `changedHash` is the same value from the same function, so review and proofs go stale on the same changes.
- `rerun` (also inside `ship`) keeps every transcript after a merge of `main` that changes none of the branch's files, and rewrites a proof recorded before this change once.
- The evidence file format accepts `changeHash` as optional (product-written bundles have none) and rejects a malformed one.
- Your to-do on human-merged PRs now says "Update branch" is safe instead of forbidding it, and that it dismisses approvals, so click it before you approve.
- `docs/architecture.md` and the `work-ticket` skill describe when a proof goes stale, when it stays current, and what still catches a change on `main` that only a proof depends on.

## After merge

none

## Risks and deviations

- **Do not click "Update branch" on this PR itself.** The required `gate` check judges this PR with the tools on `main`, which still compare the whole-tree hash; the to-do above becomes true for the PRs after this one. If `main` moves before you merge, ask the agent to ship again.
- What is given up: a proof that passed against an older `main` is not flagged stale when `main` changes a file the proof depends on but the PR does not. `gate-exec` still re-runs every proof on the PR head, which the ruleset keeps up to date with `main`; a bypass merge does not enforce that.
- The to-do text adds "It dismisses approvals, so click it before you approve" to the wording in the ticket, because the ruleset dismisses approvals on every push.
- Proof criterion P2 was tightened after start: the gate prints only `✔ evidence` for a passing check, so P2 asserts that line instead of the check's own `proof runs current` line.
- The file-hashing code of `tools/review.mjs` moved into `tools/lib/source-hash.mjs`, which covers part of #71.
- The ticket left the product out, but a product test reads every evidence file in this repo with the product's strict format, so the product format (`packages/core`) now accepts `changeHash` and keeps it as read. The product still neither writes nor compares it; that is #192.
- Open PRs started before this merges fail the `evidence` check (locally, and in the required `gate` check from their next CI run on, which then uses these tools) until the agent ships each of them once more; that `ship` merges `main` and rewrites their proofs once.

## Untested until merge

- The required `gate` check judging a later PR with these tools, and a real "Update branch" click keeping that PR green: both need this code on `main`.
