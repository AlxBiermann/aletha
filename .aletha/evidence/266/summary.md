## Summary

Until now only the root lockfile was checked against the npm advisory database; the reference fixtures' own lockfiles (`vite-react`, `electron`, and `next` once PR #306 merges) were not. The `fixtures` workflow now has an advisory job `audit (<fixture>)` per fixture, built from the same list as the smoke jobs, so a new fixture is audited without editing the workflow. It is not a required check and does not open a `main-red` issue: a fixture advisory shows as a red `audit (<fixture>)` check with an error that names the fixture, while your merge stays possible.

## Changes

- New job `audit` in `.github/workflows/fixtures.yml`: one check per fixture folder, running `pnpm --dir "fixtures/reference/<name>" audit --audit-level high` against that fixture's lockfile; nothing is installed, nothing cached, no step gets the token, actions pinned by SHA as in the `fixtures` job.
- A high or critical advisory makes the check red with `::error::fixture <name>: pnpm audit reports advisories at high or above (Severity: …)`; pnpm's table above it names each package, the advisory and its GHSA link.
- An unreachable registry or audit endpoint also makes it red, but the error says `pnpm audit exited <n> without a report, so no finding`, so you can tell an outage from a finding.
- Exit 0 without pnpm's summary line is red too (fails closed, like the root audit).
- Runs when a PR or a push to `main` touches `fixtures/reference/**` or the workflow, every Monday 05:17 UTC (so newly published advisories show up), and by hand.
- `docs/architecture.md` describes the job under "Reference fixtures" and points to it from the root `audit` bullet of "Gate architecture".

## After merge

none

## Risks and deviations

- The job's time limit is 10 minutes, not the ticket's 5: pnpm tries the audit endpoint three times, and a hanging endpoint costs up to 60 s per try plus the pauses (about 4 minutes), which together with checkout and setup would not fit in 5.
- An advisory in a fixture is ignored only through `auditConfig.ignoreGhsas` in that fixture's `pnpm-workspace.yaml` (a protected file, so your change).
- A red weekly run is visible only in the Actions tab (Actions → fixtures); nothing notifies you. An issue per new fixture advisory would be a separate ticket if you want one.
- An agent PR that touches a fixture sees a red `audit (<fixture>)` and `ship` stops on it, as it already does on a red `fixtures (<fixture>)` smoke; such a PR needs you anyway once it touches a fixture's lockfile.
- The seeded vulnerable case was tried locally only, in a temporary copy of `vite-react` with `lodash@4.17.20` added to its lockfile (nothing committed): the same step printed pnpm's table (`Command Injection in lodash`, GHSA-35jh-r3h4-6jhm, and GHSA-r5fr-rjxr-66jc), then `::error::fixture seeded: pnpm audit reports advisories at high or above (Severity: 2 moderate | 2 high)` and exited 1. The proofs use a stub `pnpm` because CI re-runs them offline.
- Locally on 2026-11-23 both `vite-react` and `electron` report `No known vulnerabilities found`, and `zizmor 1.32.0 --offline --no-config .github/` reports no findings.

## Untested until merge

- The weekly schedule and pushes to `main` run only after merge. This PR's own `fixtures` run (https://github.com/AlxBiermann/trellis/actions/runs/45231869796) already ran the new checks: `audit (vite-react)` and `audit (electron)` both green, each printing `No known vulnerabilities found` (about 15 s per job), next to green `fixtures (vite-react)` and `fixtures (electron)`.
