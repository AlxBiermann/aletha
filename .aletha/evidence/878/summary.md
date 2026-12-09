## Summary

`aletha receipt check` (#875) had no feature map and no driver in the `verify-aletha` skill, so a
later change to the receipt code was neither flagged by `map-drift` nor driven end to end. This
adds the map `delos-receipt`, its driver and a small repo fixture. A change to
`packages/core/src/delos-receipt*`, `packages/cli/src/receipt/**` or `fixtures/delos-receipt/**`
now needs the map updated and the feature driven again.

## Changes

- New map `.agents/skills/verify-aletha/features/delos-receipt.md`: branch rule, files and caps, trust anchors on the base ref, rule order, report lines, CI repo binding, and the limits (the check never fetches; locally the base ref can be moved).
- New driver `.agents/skills/verify-aletha/drivers/delos-receipt.mjs`: in a temp repo it pins a fresh Ed25519 and a fresh P-256 public key on `refs/remotes/origin/main` (no key in any file), takes the change key from an `aletha evidence run` record, signs bundles and asserts the exact line and exit code of every rule: `base-missing`, `receipt-missing`, `receipt-invalid` (over the cap, a symlink), `bundle-missing`, `bundle-invalid` (not JSON, a directory), `bundle-hash`, `receipt-mismatch`, `key-missing` (key pinned only on the branch), `key-invalid`, `signature`, `repo`, `issue`, `stale`, `verdict`, `isolation`; green for both key types; off a ticket branch, a bidi branch name escaped, inside a proof run, the gate judge's prefix, and the refusals for an unusable policy and outside a git repository.
- The map lists, under "Not driven", each remaining claim with the test that covers it.
- New fixture `fixtures/delos-receipt/repo/`: a policy (`branchPrefix: "bot/"`, `board.repo` `example/app`) and `src/app.js`; the note in `fixtures/delos-receipt/source.json` now excepts `repo/` from the files copied from Delos.

## After merge

none

## Risks and deviations

- Scope gained `fixtures/delos-receipt/source.json` after the review, so its note no longer claims `repo/` is a copy from Delos.
- Proof P5 was added after the review: with the `signature`, `repo`, `issue` or `verdict` rule switched off in a scratch copy, the drive fails naming that case. The PR records it with `--criteria-changed`.
- The CI repo binding (`GITHUB_ACTIONS` with `GITHUB_REPOSITORY`) is described in the map but not driven: the drive's environment drops `GITHUB_ACTIONS`; `packages/cli/src/receipt/check.test.ts` covers it.

## Untested until merge

none
