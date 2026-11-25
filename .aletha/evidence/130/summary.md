## Summary

From this PR on, agents work as the GitHub App `trellis-ai-workflow-agent[bot]` instead of your account: the ticket tools push, open PRs, arm auto-merge and set ticket status as the App, and ticket status lives in `status:` issue labels instead of the Project board. The App cannot see the bypass list of the `main` ruleset, so before arming auto-merge `ship` now checks every rule except that list and says the list is yours to check with `node tools/setup/github.mjs`. This PR is the first one the App opened, so you review it as code owner.

## Changes

- `.trellis/policy.json` selects the App (`identity.agent: "app"`) and the label tracker (`tracker.adapter: "github-labels"`).
- Before arming auto-merge, `ship` as the App compares the rules and their settings with `.github/ruleset-main.json`, never asks for the bypass list, and prints `ship: bypass actors not visible to the App token; checked by the owner with node tools/setup/github.mjs`. As your login (rollback) it still compares the bypass list too.
- The Workflows probe ran as the App and is recorded on #29 and in `docs/architecture.md`: a new branch whose workflow files differ from `main`'s is refused; a branch that merges `main` and so ends up with `main`'s workflow files is accepted.
- `docs/architecture.md`: principle 6 is now "Separate agent identity"; it adds what is still exposed and a rollback paragraph. `AGENTS.md` says sessions start through the launcher. The command guard's header names the App, the ruleset and `tools/setup/github.mjs` as the real controls.
- The ticket tools' tests no longer copy this repo's identity and tracker into their scratch repos, so they pass under either setting.

## After merge

- Grant the App the Workflows permission: https://github.com/settings/apps/trellis-ai-workflow-agent/permissions → Repository permissions → Workflows → "Read and write" → Save changes. Then accept it on the installation: https://github.com/settings/installations/183612285 → "Review request" → Accept new permissions.
- In your own terminal (not an agent session), on an up-to-date `main`, check the settings and the bypass list; expected last line `setup: in sync`:

      git switch main && git pull --ff-only && node tools/setup/github.mjs

- Start every agent session through the launcher from now on, check first:

      node tools/identity/agent-session.mjs --check -- true
      node tools/identity/agent-session.mjs -- omp

- The Project board is no longer written by the ticket tools (only "Item closed → Done" still runs). See the queue by label instead: `gh issue list --label status:ready`.
- Check and record on #29 the four "Verify after merge" points of #130: this PR's author is `trellis-ai-workflow-agent[bot]` and `mergedBy` is you (`gh pr list --state merged --head agent/130-app-identity-cutover-identity-agent-app --json number,author,mergedBy`); the next ticket without protected files auto-merges with the `github-actions[bot]` approval; its squash commit's author is `358649588+trellis-ai-workflow-agent[bot]@users.noreply.github.com` (`git fetch && git log -1 --format='%an %ae' origin/main`); and a merge of an open protected PR, number N, through the launcher's `gh` fails with a review-required error:

      node tools/identity/agent-session.mjs -- gh pr merge N --squash

## Risks and deviations

- Probe deviation: `git merge origin/main` from the commit before #129 was a fast-forward (no merge commit), so the probe added one commit of its own before merging, to get a real merge commit as `ship` makes one. The first push, of the branch with no commit of its own, was already refused.
- Not probed: updating a branch that is already on GitHub with a merge that brings in a newer `main`'s workflow change. Without Workflows that push may be refused; `ship` then names the missing permission and stops.
- Granting Workflows lets the App push workflow files to any branch. A workflow on such a branch runs with its own token and can approve PRs as `github-actions[bot]`, which fills the approval count but never the code-owner review; a workflow change in a PR is a protected path and still needs you.
- Nothing automated checks the bypass list any more: only your `node tools/setup/github.mjs` run does.
- The launcher is tier "convention": your stored login stays reachable to a process that bypasses it on purpose, until #132.
- Rollback: set `TRELLIS_IDENTITY=shared` in a session started without the launcher, then a PR of yours sets `identity.agent` back to `"shared"` and `tracker.adapter` back to `"github-project"`, merged through the admin bypass; board statuses must then be set by hand.

## Untested until merge

- `ship`'s ruleset check as the App on the merge path: this PR takes the human path (protected files), so it never reads the ruleset. The next ticket without protected files is the first live run; it should print the bypass line and arm auto-merge.
- Whether your code-owner approval on an App-authored PR satisfies the ruleset and lets you merge with the normal button.
