## Summary

CI ran out of the month's Actions minutes on 2026-11-23. This PR stops the two runs that bought nothing: a push to `main` now runs only the static `gate` job (the merged tree is the PR head that `gate-exec` and `workflow-lint` already tested), and the dependency `audit` moves into its own workflow that runs only when a pull request changes the lockfile or a manifest, plus once a day on `main`. Pull requests run exactly what they ran before, minus `audit`; the required checks `gate`, `gate-exec` and `workflow-lint` and the ruleset are unchanged, and none of them can be skipped on a pull request. After a merge through the admin bypass you can run the full set on `main` by hand with `gh workflow run gate --ref main`.

## Changes

- `gate.yml`: `gate-exec` and `workflow-lint` get `if: github.event_name != 'push'`, so a push to `main` runs only `gate`; `main-red` needs `gate`, `gate-exec` and `workflow-lint` and fires on any red run on `main` (a push, or a run dispatched on `main`), never on a pull request.
- `gate.yml`: new `workflow_dispatch` trigger runs all three jobs on the chosen ref; `gate-exec` checks out a dispatched branch by name, so `rerun --check` re-runs a ticket branch's proofs and nothing elsewhere; the coverage step stays pull-request only; pushes and dispatched runs no longer share a concurrency group.
- New `audit.yml` (job `audit`, not required): runs on pull requests that change `pnpm-lock.yaml`, `package.json`, `packages/*/package.json`, `pnpm-workspace.yaml`, `.npmrc` or `audit.yml`, daily at 05:07 UTC on `main`, and by hand; it tells a finding from an unreachable registry, and a red run on `main` files a `main-red` issue.
- `fixtures.yml`: the per-fixture audits also run on the six days the weekly run does not cover (`27 5 * * 0,2-6`); the smokes still run weekly.
- New `tools/ci/workflows.test.mjs` with three small readers (`workflow-yaml.mjs`, `workflow-expr.mjs`, `workflow-sim.mjs`): it evaluates every `if:` and `needs:` of the workflows the way GitHub does, for every kind of pull request (each activity type, draft or not, ticket branch or not, fork or not, bot or owner), and fails on each mistake it was written against (a required job skipped on some pull request, a job that runs on a push to `main`, `main-red` that misses a red `gate`, a dispatched run that reads a missing pull request, `audit` without its daily schedule).
- `docs/architecture.md`: which event runs which job, what the push change gives up, the bypass command, the new `audit`, the fixture audits' schedule, and the smaller flake-rate sample; the "Actions out of minutes" override (#364) now names `gh workflow run gate --ref main` as the green `gate` and `gate-exec` run on `main` that ends it.
- Billed minutes per run, measured from the API (read-only; each job's duration rounded up to whole minutes as GitHub bills): pull-request run 45248722385 (#280, 2026-11-23) 10 before (`gate-exec` 379 s → 7, `gate` 58 s → 1, `audit` 12 s → 1, `workflow-lint` 9 s → 1), 9 after; push run 45249875739 on `main` (the push after a merge, same day) 9 before (`gate-exec` 250 s → 5, `gate` 72 s → 2, `audit` 15 s → 1, `workflow-lint` 10 s → 1), 2 after. Means of that day: pull request 10.0 → 9.0 (a lockfile PR keeps 10.0), push 8.3 → 1.5.
- Per day at 2026-11-23's volume (96 PR runs, 84 of them successful and 95 with an `audit` job; 42 pushes; 138 `gate.yml` runs with 1,254 billed minutes in all): 382 billed minutes less (push runs: `gate-exec` 203, `audit` 42, `workflow-lint` 42; PR runs: `audit` 95, since none of that day's 47 PR branches changed the lockfile or a manifest), plus about 5 for the scheduled audits (root `audit` 1, fixture `discover` 1, three fixture audits 3): about 377 a day less, 26 % of that day's 1,450.

## After merge

- Once Actions runs again (2026-12-01), check `main` with the full set: `gh workflow run gate --ref main`, then `gh run watch` on the run that `gh run list --workflow gate --event workflow_dispatch --limit 1` names. Do the same after every merge through the admin bypass.
- Run the new audit once by hand to see it work before its first scheduled run: `gh workflow run audit --ref main`, then `gh run list --workflow audit --limit 1`.
- PR #334 (#241) changes `gate.yml` and its test `tools/ci/evidence-workflow.test.mjs` asserts `main-red` needs `[gate, gate-exec, audit, workflow-lint]` and the old step conditions: whichever of the two merges second must merge `main` and update its side (its new job `evidence-link` runs on pull requests only, which `tools/ci/workflows.test.mjs` expects to be added to its event table).

## Risks and deviations

- `audit`'s path list adds `pnpm-workspace.yaml` and `.npmrc` (they change its verdict: `auditConfig.ignoreGhsas`, the registry) and `audit.yml` itself to the three files the ticket named; the ticket was tightened to say so before `start`.
- A red `audit` of `main` files a `main-red` issue rather than relying on GitHub's failure notification: GitHub notifies of a failed scheduled run only the user who created the workflow or last changed its cron line, here an agent's bot commit. As before #357, an unreachable registry also turns `main` red; the issue body says which of the two it was through the run's error line.
- `main-red` now also fires for a red run dispatched on `main`, which is the point of the bypass check.
- A dispatched `gate-exec` checks out the branch tip when the job starts, `gate` the commit the dispatch named: a push in between makes them judge different commits.
- No run on `main` saves `gate-exec`'s dependency cache after a lockfile change any more (only a dispatched one does), so each PR's first `gate-exec` run installs without it and saves its own entry of about 39 MB. No billed minute: on 2026-11-23 the install took 4 s without a cache and 3 to 4 s plus 4 s of restoring with it.
- The `main-red` script of `audit.yml` is a copy of the one in `gate.yml` (own title and body); both files say so.
- What the push change gives up: a flaky or runner-dependent failure of tests or proofs on `main` after a merge is seen only in the next pull request's run; a bypass merge is not tested on `main` unless the dispatch above is run. The flake rate keeps counting push attempts, but they can now flake only in the static checks.
- The ticket asked for this PR's own run and the first push after it; no Actions run happens before 2026-12-01, so the table uses the last successful PR run and push run of 2026-11-23 instead.

## Untested until merge

- No Actions run has executed these workflows: GitHub's own evaluation of the new `if:` conditions (job skipped on push, reported as success), the `workflow_dispatch` trigger (it exists only once `gate.yml` and `audit.yml` are on the default branch), the `paths` filter of `audit.yml`, both new cron schedules and the `github.event.schedule` match in `fixtures.yml`, and the `main-red` issue from a red scheduled `audit`.
- `actions/checkout` with `ref: refs/heads/<branch>` on a dispatched `gate-exec` (expected: a local branch of that name, so the ticket-branch detection sees it), and `pnpm audit` on the Linux runner.
- Checked locally only: `actionlint` 1.7.12 with `shellcheck` 0.11.0 and `zizmor` 1.32.0 (`--offline --no-config`) report nothing on `.github/`, and the workflow test passes with a scrubbed environment on macOS.
