## Summary

`aletha init` needs a first `.aletha/policy.json` for a repository that has none, and the policy schema could not say "auto-merge is off" without an invented override. Both policy readers (the product's `parsePolicy` and Stage 0's `validatePolicy`) now require `autoMerge.override` only while `autoMerge.enabled` is `true`. The new pure planner `initialPolicy({ repo })` in `@aletha/core` returns that first policy: auto-merge off, no override, one ticket in progress, and a fixed list of protected paths. This repository's own policy is unchanged and still valid in both readers. The PR waits for you because it changes `tools/lib/policy.mjs`, its test and `eslint.config.js`.

## Changes

- `autoMerge.override` is required while `autoMerge.enabled` is `true` and optional while it is `false`, in both readers.
- Auto-merge on without an override is refused as before, with the same line: `autoMerge.override: Invalid input: expected object, received undefined` (product) and `"autoMerge.override" is missing` (Stage 0).
- An override that is present while auto-merge is off is accepted and still checked: an owner may switch auto-merge off and keep the record; an empty `reason` there is refused.
- Three new shared cases under `fixtures/policy/cases/` pin both readers: `valid/auto-merge-off-without-override.json`, `invalid/autoMerge.override--missing-when-enabled.json` and `invalid/autoMerge.override.reason--empty-when-disabled.json` (the ticket named the first two; the third pins the row above).
- `initialPolicy({ repo })` and `INITIAL_PROTECTED_PATHS` are exported from `@aletha/core`; a `repo` that is not `<owner>/<repo>` is refused with `board.repo: …`.
- `eslint.config.js`: the branch-prefix rule ignores exactly `packages/core/src/init-policy.ts`, because that file writes the default prefix `agent/` into a new repository's policy, which is the value every other place then reads. No other file is exempt.
- The `policy-check` driver runs the two new cases; the four feature maps that cover the policy schema say the new rule and were driven again.
- New section `docs/architecture/init-policy.md` with its line in the index.

## After merge

none

## Risks and deviations

- Criterion P5 changed after `start` (a review finding): its two temp files now live in a `mktemp -d` directory instead of fixed names in the shared temp directory, so two runs at once cannot collide. Same command otherwise, same expected output.
- Scope gained one file after `start`: `packages/cli/src/policy/policy-cases.test.ts`. The test that Stage 0's reader accepts the planned policy lives there, because a core test may not read files or import `tools/`. The issue's Scope was edited for it.
- `fixtures/hook/repo/.aletha/policy.json` keeps its invented override. The ticket does not ask to remove it, the file is outside Scope, and the vendored bundle would refuse that fixture without it until the next promote.
- The vendored bundle `tools/vendor/aletha.mjs` keeps the stricter rule until the next promote, as the ticket says: until then it refuses a policy with auto-merge off and no override.
- `docs/architecture/init.md` still calls the `initialPolicy` planner "not built yet"; that file is outside this ticket's Scope.
- The planner takes only `repo`, as the ticket specifies. The protected list is fixed and does not depend on the detected stack or package manager; it names all four package managers and all four harnesses.
- The index line in `docs/architecture.md` stands after `protected-paths.md`, and the export lines in `packages/core/src/index.ts` after the `correction-proposal.ts` block (the orchestrator's anchor, not alphabetical).

## Untested until merge

- P1 pipes the planned policy into `policy check /dev/stdin`; this ran on macOS only. Behind a shell pipe `/dev/stdin` is a pipe on Linux too, but no Linux runner has run it.
- All tests and proofs ran on macOS only; no Actions job runs before the merge.
