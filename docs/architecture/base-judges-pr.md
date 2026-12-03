# Base judges PR

- **Base judges PR.** In `gate`, a PR is judged by the default branch's gate: its launcher,
  bundle, `.aletha/gate.json`, policy and the Stage 0 scripts the rows call
  ([One command](one-command.md), #387). A PR that changes a static check, drops, weakens or adds
  a row of its own `.aletha/gate.json`, or changes its own launcher or bundle, is judged by the
  default branch's version: land a check change before content that relies on it, and a new row
  judges PRs once it is on the default branch. One exception: `agents-md` accepts `gate:<id>`
  tokens for the row ids of the judge's `.aletha/gate.json` and of the judged tree's, both read
  as data and never executed, so a new row and its `AGENTS.md` line ship in the same PR (a missing
  or unreadable config, or one without row ids, is red, naming the file). Before #387 the
  vocabulary was Stage 0's `CHECKS` plus the `CHECKS` block of the judged tree's
  `tools/gate/run.mjs`; every Stage 0 check then left `CHECKS` as its row became a product check
  or a script of the judge (#248), `feature-map` and `map-drift` first (#392), and the runner went
  in #404. **Bootstrap** (gone since #387, which did #77): a judging commit from before the phase
  split (#64) had no `--phase`/`--root`, and the `gate` job then let the PR's own `tools/` judge;
  now `base/` always judges, and a `base/` without `tools/gate/launch.mjs` fails the job. Stage 1
  started the same way: the PR that added `feature-map` and `map-drift` (#6) was judged by a
  `main` without them, so in CI only its own proofs exercised them (in `gate-exec`); `gate` ran
  them from the PR after it. The same held for `ratchet` and its re-promoted bundle (#54), and
  holds for every new row.
- **Still exposed.**
  - `gate-exec` executes the PR's test files, `vitest.config.ts` and every proof command. A test
    can print `gate: GREEN` and exit 0. Its verdict guards against honest mistakes, not against a
    deliberate PR, which is why it is a separate check with no token and why it decides nothing
    about protection.
  - A PR that edits a protected file executed by `gate` (`eslint.config.js`,
    `eslint.config.ratchet.js`, `.dependency-cruiser.cjs`, the lockfile, or the workflow itself,
    since `pull_request` workflows run from the PR's merge with its target branch) can make its own
    `gate` green. Those PRs wait for the code owner's approval, which the App that authors them
    cannot give (#130). The same holds for a PR into another branch whose `gate.yml` was changed
    there; retargeting it to `main` re-runs `gate` (`edited`).
  - The `evidence` check in `gate` validates files, not outcomes: bundle, transcripts and source
    hash, and the proof commands as data (#229: no run of the test suite). The exit codes are
    re-verified in `gate-exec`.
  - The agent identity (#29), at tier convention: the owner's stored `gh` login, keychain, git
    helpers and SSH key stay reachable to a process in an agent session that bypasses the
    launcher on purpose, and to MCP servers or shell start-up files with credentials of their own
    ([Agent sessions](agent-sessions.md)). With that token an agent could still merge through the admin bypass, edit
    the ruleset or approve as the code owner. Tier isolated (#132) closes it.
  - Bypass actors of the `main` ruleset: no automated check sees them. Neither the App token
    (`ship`'s precheck) nor the workflow token (the `ruleset-drift` job) is shown
    `bypass_actors`; only the owner's `node tools/setup/github.mjs` diff compares them, after
    every ruleset change and whenever he runs it.
  - Once the owner grants the App `Workflows: Read and write`, an agent can push workflow files
    to any branch: a `pull_request` workflow there runs with its own token and can forge a
    `github-actions[bot]` approval ([Who can forge it](code-owner-enforcement.md)). Such a push to a PR is protected and
    needs the code owner. Whether the workflow token may dismiss reviews on `main` is still
    untested (#29).
