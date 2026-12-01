# Actions out of minutes

- **Actions out of minutes: merges by the owner's bypass after a local gate run, from 2026-11-23
  until 2026-12-01. Ended by #362.** From about 19:38Z on 2026-11-23 GitHub Actions started no job
  for this repository; each job ended within seconds with the annotation "The job was not started
  because recent account payments have failed or your spending limit needs to be increased". The
  month's included minutes were used up: about 630 workflow runs in November, 247 of them on
  2026-11-23, and a `gate` run billed about 10 minutes. The owner decided the same evening not to
  raise the budget. Until the minutes reset on 2026-12-01, `gate`, `gate-exec` and
  `workflow-lint` failed on every PR without running a step, and so did `protected-paths` and the
  other jobs (`audit` too, where a lockfile PR or its daily schedule started it, #357). No PR
  merged by itself: the App is no bypass actor, and the `protected-paths` bot approval is an
  Actions job. The owner merged each PR through the pull-request-only admin bypass instead, after
  the local verification below. That was the override in `overrides` of `.aletha/policy.json`
  (granted by `AlxBiermann` on 2026-11-23, `until` 2026-12-01; recorded by #356, removed by #362),
  and it is why the history shows squash merges with failed checks. The first four were #355,
  #360, #359 and #358, merged on 2026-11-24 between 09:42:01Z and 09:42:16Z (`1c86dee` to
  `509e3cc`), each with the verification's result lines as a PR comment.
  - **Procedure, per PR.** The agent shipped as usual: `node tools/ticket.mjs ship` merged
    `origin/main`, re-ran the proofs, pushed and opened the PR, and exited 1 when the checks failed
    without running (`a required check failed` on the human path, `a check failed (log above)`
    with auto-merge armed). The orchestrator then ran a script it kept outside the repository,
    unreviewed (#363, which would have turned it into a tool in `tools/ci/`, was closed as not
    planned), which checked in this order:
    1. Preconditions: the ticket's worktree is at the PR's head, the primary checkout is clean and
       at `origin/main` after a fetch, the worktree is clean and contains `origin/main`. It also
       counted the protected files the PR changes.
    2. `gate`: from the primary checkout on `main`,
       `CI=true node tools/gate/run.mjs --phase static --root <worktree>`, the default branch's
       judge against the PR's tree, the same call as CI's
       `node base/tools/gate/run.mjs --phase static --root pr` but on the worktree's existing
       install (see below).
    3. Proof coverage: `node tools/ticket.mjs coverage --root <worktree>` from the same checkout,
       with `GITHUB_HEAD_REF` set to the PR's branch.
    4. `gate-exec`: in the worktree, with `GH_TOKEN` and `GITHUB_TOKEN` removed and `CI=true`,
       `pnpm gate --phase exec`, then `node tools/evidence.mjs rerun --check`; afterwards the
       worktree had to be still clean.
    5. `workflow-lint`: only when the PR changed `.github/workflows/`, and then only `actionlint`
       if it was installed; zizmor did not run.

    The script printed one line per step and a verdict (`Result: all local checks pass.` or
    `Result: NOT verified, see ✖ above.`); the orchestrator posted them as a PR comment. The owner
    read it, approved and merged with the bypass. After each round of merges the full `pnpm gate`
    ran on `main` locally, in place of the `main-red` job.

  - **Procedure, per batch (from 2026-11-25).** The orchestrator verified the PRs of a round
    together as well: it emulated their squash merges onto `main` one after the other and ran the
    full `pnpm gate` once on the merged tree. After the owner had merged them,
    it compared the tree hash of the new `main` with the tree it had verified, so that the commit
    on `main` was the tree the gate had passed.
  - **Not covered meanwhile.** The Linux runner: tests and proofs ran on macOS with other tools
    installed (a proof that uses `rg` passes there and fails on Ubuntu), with the tokens removed
    from the environment but with network, unlike `gate-exec`. No fresh install: CI runs
    `pnpm install --frozen-lockfile --ignore-scripts` on the PR's tree in `gate` and `gate-exec`,
    the script used the `node_modules` that `start` installed in the worktree, so a manifest that
    no longer matched the lockfile (for example in an unprotected `packages/*/package.json`) went
    unnoticed. zizmor (`workflow-lint`) did not run; a PR that changed a workflow got at most
    `actionlint`, and no changed workflow ran: six of them changed in the window (`gate.yml`,
    `audit.yml` new, `fixtures.yml`, `metrics.yml`, `protected-paths.yml`, `ruleset-drift.yml`;
    #365, #334, #471, #533, #553, #569). `audit`, `fixtures`, `ruleset-drift` and `protected-paths`
    did not run (no label, no bot approval; the script only counted protected files). No
    `main-red` issue was filed: a red `main` showed only in the local gate run after a round. The
    judge was not independent: the checks ran on the owner's machine, in the orchestrator's
    session, with the owner's login, so the side being checked ran its own checks.
  - **Commits merged under it.** 111 commits on `main` (first parent), from `1c86dee` (#355,
    2026-11-24) to `30c50cb` (#573, 2026-11-29):
    `git log --first-parent --format='%h %ad %s' --date=short --abbrev=8 1c86dee^..30c50cb`. No CI
    run tested
    any of them alone; the first that covered their combined tree is the dispatched `gate` run at
    `30c50cb` below. The full list is in the evidence of #362 (`.aletha/evidence/362/P6.txt`).
  - **How it ended.** The minutes reset on 2026-12-01. A push to `main` runs only `gate` (#357,
    [Which event runs which job](security-checks.md)), so the first full run was dispatched by
    hand (`gh workflow run gate --ref main`), and the first PR after it ran on real CI:
    - 2026-12-01T18:29Z, `workflow_dispatch` on `main` at `30c50cb`: `gate`, `gate-exec` and
      `workflow-lint` green on the first try
      ([run 46715283497](https://github.com/AlxBiermann/aletha/actions/runs/46715283497)).
      `fixtures` and `ruleset-drift` dispatched on the same commit: green. `audit`: red for an
      advisory published meanwhile, not for a merged change (#574, the `main-red` issue). `metrics`:
      red for a GitHub 502 on one jobs call (#576).
    - PR #575 (#574) updated `pnpm-lock.yaml`: `gate`, `gate-exec`, `workflow-lint` and
      `evidence-link` green
      ([run 46719417041](https://github.com/AlxBiermann/aletha/actions/runs/46719417041)), `audit`
      green ([run 46719416948](https://github.com/AlxBiermann/aletha/actions/runs/46719416948)),
      `protected-paths` red as designed for a protected file; merged on 2026-12-01 as `2f58bc2`
      with the owner's approving review, a normal squash merge without the bypass.
    - 2026-12-01T19:24Z, `push` on `main` at `2f58bc2`: `gate` green, the other jobs skipped by
      the workflow's own conditions
      ([run 46725874871](https://github.com/AlxBiermann/aletha/actions/runs/46725874871)); `audit`
      dispatched on it: green.

    #362 then removed the entry from `overrides`. The `main` ruleset and its committed copy
    `.github/ruleset-main.json` were not changed: the admin bypass of the solo preset
    ([This repo vs. the product](this-repo.md)) stayed as it was before the override.
