## Summary

Local mode (#918) needs a policy without a GitHub repository and a base branch other than `origin/main`. Both policy readers, the product's `parsePolicy` and the ticket tools' `validatePolicy`, now accept `tracker.adapter: "local"` with `board` left out, and an optional `base` that must be a full ref name such as `refs/heads/trunk`. For a repository that already has a policy nothing changes; nothing reads `base` yet. This repo's ticket tools refuse the local tracker by name.

## Changes

- `tracker.adapter` may be `"local"`; then `board` may be absent. A `board` that is there is still checked.
- Without the local tracker, a missing `board` is refused as `board: required unless tracker.adapter is "local"`.
- New optional key `base`: a ref name starting with `refs/` without whitespace, `..`, `~`, `^`, `:`, `?`, `*`, `[` or a backslash; anything else is refused on the key `base`.
- Ten new shared cases in `fixtures/policy/cases/` hold both readers to the same answers.
- `tools/ticket.mjs` refuses a local-tracker policy as soon as a command reads the policy, and `trackerFor` refuses it too: "the product's task store … tools/ticket.mjs needs github-labels or github-project".
- `aletha update` refuses a local policy without `board` with the existing `pass --repo` line; before this change it would have crashed.

## After merge

none

## Risks and deviations

- The owner approved starting despite the Scope overlap with #911 on `.agents/skills/verify-aletha/features/evidence.md` (2026-12-09, `--allow-overlap`). This ticket changes only that map's gotcha paragraph on policies; #911 changes its `last_verified`.
- The ticket says `packages/cli/src/correct/github.ts` reads `policy.board.repo`. It does not: it compares with the `origin` remote, so it needed no change. The product reader the ticket missed is `packages/cli/src/init/update/plan.ts` (`policyRepo`). It now handles a policy without `board`, with a new test in `packages/cli/src/init/update/check.test.ts`.
- `packages/cli/src/receipt/read.ts`, which came from `main` while this branch was open, also reads `board.repo`. A base policy without `board` now counts as naming no repository, so `receipt check` refuses with its existing `base-missing` line. That line says the policy is missing, which is inaccurate for a policy that only names no repository. It still refuses, and a receipt is checked only in the GitHub flow, which always has a `board`.
- Files outside the ticket's Scope: `tools/ticket/cli.mjs` (the refusal in the command context, so no ticket command reads a missing `board`), `packages/cli/src/init/update/plan.ts` and `check.test.ts`, `packages/cli/src/init/setup/run.test.ts` (`board?.repo` for the type), and the maps `init.md` and `update.md`, which cover those files. I drove `init` and `update` again by hand (both `ok`); they are not among the ticket's proofs. The test in `check.test.ts` also shows that `init` keeps a local policy without `board` unchanged.
- `tools/identity/agent-session.mjs`, `tools/identity/app-token.mjs` and `tools/setup/github.mjs` still read `board.repo` directly. They read this repository's own policy, which always has a GitHub tracker and a `board`, so they stay as they are.
- If a policy has several defects, the product reader reports a missing `board` only once the other keys parse, because the check runs after the schema.

## Untested until merge

none
