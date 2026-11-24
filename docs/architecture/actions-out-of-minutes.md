# Actions out of minutes

- **Actions out of minutes: merges by the owner's bypass after a local gate run, from 2026-11-23
  until 2026-12-01.** Since about 19:38Z on 2026-11-23 GitHub Actions starts no job for this
  repository; each job ends within seconds with the annotation "The job was not started because
  recent account payments have failed or your spending limit needs to be increased". The month's
  included minutes are used up: about 630 workflow runs in November, 247 of them on 2026-11-23,
  and a `gate` run bills about 10 minutes. The owner decided the same evening not to raise the
  budget. Until the minutes reset on 2026-12-01, `gate`, `gate-exec` and `workflow-lint` fail on
  every PR without running a step, and so do `protected-paths` and the other jobs (`audit` too,
  where a lockfile PR or its daily schedule starts it, #357). No PR
  merges by itself: the App is no bypass actor, and the `protected-paths` bot approval is an
  Actions job. The owner merges each PR through the pull-request-only admin bypass instead, after
  the local verification below. That is the override in `overrides` of `.trellis/policy.json`
  (granted by `AlxBiermann` on 2026-11-23, `until` 2026-12-01; recorded by #356), and it is why
  the history shows squash merges with failed checks. The first four were #355, #360, #359 and
  #358, merged on 2026-11-24 between 09:42:01Z and 09:42:16Z (`1c86dee` to `509e3cc`), each with
  the verification's result lines as a PR comment.
  - **Procedure, per PR.** The agent ships as usual: `node tools/ticket.mjs ship` merges
    `origin/main`, re-runs the proofs, pushes and opens the PR, and exits 1 when the checks fail
    without running (`a required check failed` on the human path, `a check failed (log above)`
    with auto-merge armed). The orchestrator then runs a script it keeps outside the repository,
    unreviewed (#363 turns it into a tool in `tools/ci/`), which checks in this order:
    1. Preconditions: the ticket's worktree is at the PR's head, the primary checkout is clean and
       at `origin/main` after a fetch, the worktree is clean and contains `origin/main`. It also
       counts the protected files the PR changes.
    2. `gate`: from the primary checkout on `main`,
       `CI=true node tools/gate/run.mjs --phase static --root <worktree>`, the default branch's
       judge against the PR's tree, the same call as CI's
       `node base/tools/gate/run.mjs --phase static --root pr` but on the worktree's existing
       install (see below).
    3. Proof coverage: `node tools/ticket.mjs coverage --root <worktree>` from the same checkout,
       with `GITHUB_HEAD_REF` set to the PR's branch.
    4. `gate-exec`: in the worktree, with `GH_TOKEN` and `GITHUB_TOKEN` removed and `CI=true`,
       `pnpm gate --phase exec`, then `node tools/evidence.mjs rerun --check`; afterwards the
       worktree must still be clean.
    5. `workflow-lint`: only when the PR changes `.github/workflows/`, and then only `actionlint`
       if it is installed; zizmor does not run.

    The script prints one line per step and a verdict (`Result: all local checks pass.` or
    `Result: NOT verified, see ✖ above.`); the orchestrator posts them as a PR comment. The owner
    reads it, approves and merges with the bypass. After each round of merges the full `pnpm gate`
    runs on `main` locally, in place of the `main-red` job.

  - **Not covered meanwhile.** The Linux runner: tests and proofs run on macOS with other tools
    installed (a proof that uses `rg` passes here and fails on Ubuntu), with the tokens removed from
    the environment but with network, unlike `gate-exec`. No fresh install: CI runs
    `pnpm install --frozen-lockfile --ignore-scripts` on the PR's tree in `gate` and `gate-exec`,
    the script uses the `node_modules` that `start` installed in the worktree, so a manifest that
    no longer matches the lockfile (for example in an unprotected `packages/*/package.json`) goes
    unnoticed. zizmor (`workflow-lint`) does not run; a PR that changes a workflow gets at most
    `actionlint`. `audit`, `fixtures`, `ruleset-drift` and `protected-paths` do not run (no label,
    no bot approval; the script only counts protected files). No `main-red` issue is filed: a red
    `main` shows only in the local gate run after a round. The PRs of one round are each verified
    against the same `main` and merged one after the other; the local gate on `main` after the
    round is the first run on their combined tree. The judge is not independent: the checks run on
    the owner's machine, in the orchestrator's session, with the owner's login, so the side being
    checked runs its own checks.
  - **How it ends.** On or after 2026-12-01 the first PR runs CI again. #362 removes the entry from
    `overrides` once `main` has one green `gate` and `gate-exec` run on a commit merged after that
    date (since #357 a push to `main` runs only `gate`, so that run is the one
    `gh workflow run gate --ref main` starts, the check for any bypass merge:
    [Which event runs which job](security-checks.md)), and lists the commits merged under the override so that their
    first CI run is looked at.
    The entry's `until` makes no check fail by itself ([Maturity levels](maturity-levels.md), Override).
