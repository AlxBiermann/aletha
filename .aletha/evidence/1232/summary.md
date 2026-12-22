## Summary

Merge this PR: it closes seven issues (#1216 to #1222). A repository can let Aletha merge pull
requests, switch that off when the numbers get worse, and revert a change that breaks the main line.
All of it is off by default. In this repository nothing is switched on: there is no automations file
and no new workflow here. Nothing was tried on GitHub; merges and reverts ran against a stand-in for
its API and scratch repositories only.

## Changes

- #1216: a pull request merges by itself only when nothing speaks against it, and every reason is
  named. CI, infrastructure, migrations, auth, deploy and Aletha's own rule files never do, whatever
  the policy allows.
- #1216: `autoMerge.enabled` no longer needs an override when the policy names level 3 or 4. Both policy
  readers follow the same rule.
- #1217: `aletha factory merge` merges, or arms GitHub's auto-merge, at exactly the checked commit and
  writes the audit log before and after. It never approves and never bypasses a rule. After a merge it
  goes on only while it stands on the rules it judged by.
- #1218: `aletha factory workflow merge|watch|revert` prints the workflow files, with your own GitHub App
  as an option. `aletha factory check` names an automation without its file.
- #1219: `aletha factory watch` disarms every armed pull request on a demotion and opens one issue with the
  cause, which names any that GitHub did not disarm. Until a person closes it no merge run merges.
- #1220, #1221: `aletha factory revert` reverts the one change that turned the main line red, through an
  ordinary pull request, and tells its author. Every doubt goes to a person in one issue, also when a
  call to GitHub breaks off halfway.
- #1222: `aletha factory smoke` runs the tests and the verified features after a merge, in a job without
  a secret and without write access. A red step runs twice, so that a flake is no reason to revert,
  and what could not start on the runner is not measured.

## After merge

none

## Risks and deviations

- #1221: a revert without a person needs the team's own GitHub App. GitHub holds back the checks of a
  pull request opened with the workflow token, so then the command opens the revert and an issue, and
  a person approves the checks and merges.
- #1219: the watch disarms every armed pull request, also one that a person armed, as the issue asks.
- #1217: disarming and telling a person are recorded after they happened, not before: a log that cannot be
  written must not keep a merge armed or a person uninformed. Everything else needs its line first.
- #1217, #1219, #1221: `docs/architecture/factory.md` lists 26 calls that can fail with the state each leaves
  behind and who is told; a test runs every row. When GitHub takes no issue either, only the red
  workflow run tells.
- #1217: a change someone else merges in the second between the check and the merge is not seen before
  that one merge; the run stops after it.
- #1217: GitHub keeps an armed pull request armed when someone with write access pushes. The workflow
  disarms it when the gate starts on the new commit; for the seconds before, GitHub's required checks
  are the only guard, so it arms only where the three gate checks are required. With the workflow token and the post-merge run in use nothing is armed.
- #1217: a comparison of 300 or more files, and a repository whose ruleset requires a workflow instead of
  a check, wait for a person.
- #1220: the third revert within 24 hours goes to a person. The issue text allows three, its proof
  criterion two; the stricter one is built.
- #1221: the ticket of a reverted change is named in the comment, not moved on a board: the product has no
  adapter for one.
- #1216: paths are recognised by common names. Auth code under another name must be listed in
  `protectedPaths`; the documentation says so.
- #1216: this repository's own ship tool evaluates no level: without the owner's override it now leaves the
  merge to a person. The policy keeps the override, so nothing changes here.
- Files outside the ticket's first Scope were added to it: shared modules, the maps of changed files, and
  four public pages under `docs/site/` that said this was not built.

## Untested until merge

- No merge, arming, revert, issue or dispatch ran on GitHub, and the rendered workflows have not run. The
  two reading queries ran once against this repository with a user's login; the changing calls follow
  GitHub's documentation and schema.
- That GitHub ends a commit's waiting runs in order with `queue: max`, and that the workflow token may
  read every required check, shows in the first repository that switches it on.
