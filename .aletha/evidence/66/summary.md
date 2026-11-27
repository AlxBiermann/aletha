## Summary

Ticket #66 folds five small fixes to Stage 0's hashing and evidence reader (#66, #71, #90, #419, #422). The tools now take the evidence folder from one constant, hash every file through one helper that passes paths as arguments, name the base branch by its full ref everywhere, refuse an exit code outside the safe integer range, and keep the bundle rules in the shared cases only. For this repository nothing changes in what is hashed: the source hash of its tree is byte-identical before and after (checked on five commits of `main` and on the working tree), and every committed record is still accepted by both readers.

## Changes

- `tools/lib/source-hash.mjs` excludes `EVIDENCE_ROOT` from `tools/lib/evidence-bundle.mjs` instead of its own copy of the folder name.
- `sourceHash` hashes through `worktreeObjects`, which passes paths to `git hash-object` as arguments: a file named `"a"` is now hashed as itself, not as `a`. A submodule counts by its commit id in `sourceHash`; the change key keeps ignoring it, as the product does (#430).
- `tools/evidence.mjs` uses `cell` and `codeSpan` from `tools/review.mjs`, which fold any run of line breaks, a lone carriage return too, into one space.
- The gate's `review` check reports a git failure (for example no `origin/main`) as a red result with a `next:` step instead of a stack trace.
- `changedFiles`, `ship` (merge of `main`), `start` (new branch, commits not on `main`) and `ship`'s read of the base policy use `refs/remotes/origin/main`, so a tag or local branch named `origin/main` cannot stand in for it.
- Stage 0's reader refuses an `exitCode` such as 2^53 with its usual message; the case leaves the skipped list, so both readers run it.
- `packages/cli/src/evidence/bundles.test.ts` is deleted; its stray-file check is the new shared case `invalid/screenshot.png--stray` (the real record of #1 plus a `screenshot.png`).

## After merge

none

## Risks and deviations

- `tools/lib/git.mjs` spells the full ref once more (`BASE_BRANCH`) instead of importing `BASE_REF` from `tools/lib/bundle.mjs`: the scratch tree of `tools/gate/checks/codeowners.test.mjs` copies `git.mjs` without `bundle.mjs`, and `bundle.mjs` pulls in `tools/promote.mjs`. A test pins the two spellings to each other.
- The product's `sourceHash` (`packages/cli/src/evidence/repo.ts`) still uses `--stdin-paths` and skips submodules, so for a tree with a path starting with `"` or a submodule the two writers now record different `sourceHash` values. No check compares `sourceHash`, and this repository has neither; the product side is outside this ticket's Scope.
- The Markdown helpers stay in `tools/review.mjs` rather than moving to `tools/lib/`, because `tools/ticket/criteria.mjs` (changed by #95 at the same time) imports `codeSpan` from there.
- Item 3 was already partly on `main`: the `review` check and `ship`'s changed files used the full ref, so proof P7 also passes on `main`; the remaining short names are fixed and P8 proves the default of `changedFiles`.

## Untested until merge

- The proofs and tests ran on macOS only; the Linux runner of `gate-exec` runs them first after merge.
