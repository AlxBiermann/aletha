## Summary

You asked for the PRD to follow your decisions of 2026-12-21, for the contract of the local cockpit, for promote pull requests that survive a merge of `main` (#903), and for a weekly mutation score (#615). For a user of the repository two things change: a promote ticket proves `pnpm promote --check --lagging` instead of `--check`, and a new workflow measures once a week how many planted faults the tests of `packages/core` notice. No shipped package changes. For #903, option (a) is built this way: the committed bundle must be byte for byte the build of the branch's own promote commit, not of the newest sources.

## Changes

- PRD wording: local cockpit, own GitHub App on request, Android Emulator first, Sentry as the one source, criteria for level 4, GitLab after GA, the self-hosting question answered.
- PRD status table: one row for each requirement, built, partly built or open, with the ticket that builds the open part.
- `docs/architecture/cockpit.md` is the contract of `aletha cockpit serve`: what it reads and never stores, the threats of a loopback server, why an approval is a person's act.
- `pnpm promote --check --lagging` accepts a bundle that lags behind `main` when it equals a build of the commit that promoted it.
- The same check refuses a changed byte, a bundle built from other sources, a later source change that alters the bundle, and an inlined dependency that moved or that the commit's lockfile does not resolve.
- The workflow `mutation` runs StrykerJS over `packages/core` on Sundays and by hand, with read permission and no secret. It has no floor and is no required check.
- The README says that 0.1.0 is on npm.

## After merge

- Start the first mutation run and look at its time and score: `gh workflow run mutation --ref main`.

## Risks and deviations

- The ticket asks that every later change to a bundled source came in by a merge of `main`. The check also accepts a later change of the branch itself when both bundles stay the same byte for byte, for example a changed test file. Otherwise such a branch could never turn green, because a new promote would have nothing to commit.
- The proof of `--lagging` in a pull request runs that pull request's own `tools/`. It counts only while the pull request leaves `tools/promote*.mjs`, `tools/lib/sh.mjs` and the `promote` script alone, as before with `--check`.
- StrykerJS adds 152 packages to the root dev dependencies. None has an install script, none is in a published package, and `pnpm audit` finds nothing high.
- The whole package was not measured, only samples: 690 mutants in 52 s and 1424 in 2 min 38 s, of 19 802. The time limit of 180 minutes on a hosted runner is an estimate.
- Open question for you: the PRD's business model still says that customers pay for the GitHub App with cockpit, while there is no hosted App or cockpit now. The line is unchanged, because it is a pricing decision.
- A comment in `packages/core/src/init-detect.ts` and the website still carry the old state (GitLab from GA, "pre-release"). Both are outside this ticket.

## Untested until merge

- The workflow `mutation` itself: it runs only on `main`. Its file, its summary step and the score script are tested.
