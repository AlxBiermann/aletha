## Summary

Merge this PR yourself: it adds `.delos/keys/**` to this repo's protected paths, so it touches `.aletha/policy.json` and `.github/CODEOWNERS`. The ticket asked that `aletha receipt check` refuse a repository whose policy lets an agent pin its own Delos trust anchor: a policy that existed before `aletha init` protected `.delos/keys/**` (#884) keeps its own list under `aletha update`. The check now reads `protectedPaths` from the policy on `refs/remotes/origin/main`, as it reads the keys, and when no pattern covers every `.delos/keys/<origin>/<name>.pub` it prints one line naming the fix and exits 1. This repo's own policy gets the pattern, so pinning a key here needs your merge.

## Changes

- `aletha receipt check` refuses on stderr with `receipt check: .delos/keys/** is not a protected path in .aletha/policy.json on refs/remotes/origin/main. Fix: add ".delos/keys/**" to protectedPaths and merge it` (exit 1) when the base ref's policy has no `protectedPaths` pattern covering `.delos/keys/<origin>/<name>.pub`. Matching is the policy's own (`protectedFiles`, case ignored), so `.delos/keys/*/*.pub`, `.delos/**` or `**` also pass; a pattern naming one key file does not, and `agentPaths` leaving the keys out does not count (fail-safe).
- The branch's own policy is not read for this: a branch that drops the pattern from its policy still passes only if `main` protects the keys, and a branch that adds it does not pass while `main` lacks it.
- The pure part is the new core function `keysUnprotected(protectedPaths)`, for the built-in gate check of #881 to reuse.
- `.aletha/policy.json` protects `.delos/keys/**`; `.github/CODEOWNERS` is regenerated from it (`node tools/gate/checks/codeowners.mjs --write`), one line.
- The shared protected-paths fixture mirrors this repo's lists again and gains one case for a key file.
- `docs/architecture/delos-receipt.md` and the `delos-receipt` feature map describe the refusal; the drive gains a case that moves the base ref to a commit without the pattern (refused) and back (green), and was driven again.

## After merge

none

## Risks and deviations

- Scope grew by four files, added to the issue before review: `packages/cli/src/receipt/read.ts` (reads `protectedPaths` from the base policy), `packages/core/src/index.ts` (the export), and `fixtures/protected-paths/agent-paths-policy.json` and `agent-paths.json` (a test pins that this repo's lists equal the fixture's).
- The refusal comes before every rule but `base-missing` and the branch rule: a repository that turned on the receipt check with an old policy goes red at once, even with a valid receipt, until the pattern is added on `main`.
- Locally the base ref is the checkout's `refs/remotes/origin/main`, which an agent with a shell can move; as for the keys, the policy read holds against a deceiving agent only in CI.

## Untested until merge

none
