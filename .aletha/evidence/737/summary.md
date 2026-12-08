## Summary

Today GitHub makes only a first-time contributor's fork pull request wait for your approval before its workflows run; every later one runs without (live policy `first_time_contributors`). You asked for every external contributor's fork pull request to wait. This PR declares that in `.github/repo-settings.json`, and `node tools/setup/github.mjs` now checks it with your other repository settings and sets it with `--apply`. A read-only run against the live repository printed exactly one difference: `fork_pr_approval.approval_policy: live "first_time_contributors", expected "all_external_contributors"`. It needs your merge because `tools/` and `.github/` are protected paths.

## Changes

- `.github/repo-settings.json` gets the required section `fork_pr_approval` with `approval_policy: "all_external_contributors"`.
- `--offline-check` accepts only GitHub's three values (`first_time_contributors_new_to_github`, `first_time_contributors`, `all_external_contributors`) and refuses a missing section or another value, naming the key.
- `node tools/setup/github.mjs` reads `GET repos/{repo}/actions/permissions/fork-pr-contributor-approval` and prints `fork_pr_approval.approval_policy: live <value>, expected <value>` when they differ; a failed read or an answer without `approval_policy` stops the run naming the call.
- `--apply` writes the section with one `PUT` to the same endpoint, right after the Actions settings, then reads everything again like the other sections.
- `docs/architecture/ruleset.md` ("Applying the expected state") lists the section, the endpoint and why an interaction limit is left out.

## After merge

- In your own terminal, in an up-to-date checkout of `main`, run `node tools/setup/github.mjs --apply`. It should print `setup: applied fork_pr_approval (PUT repos/AlxBiermann/aletha/actions/permissions/fork-pr-contributor-approval)` and end with `setup: in sync`.

## Risks and deviations

- An interaction limit is not part of this: GitHub lets one expire (at most six months), so a fixed expected value would turn into a difference by itself. Set one by hand under Settings → Moderation options → Interaction limits when you want it.
- With the policy at `all_external_contributors`, every fork pull request from someone without write access waits for you to press "Approve and run workflows" before CI runs on it.

## Untested until merge

- The `PUT` ran only against the stub in `tools/setup/github.test.mjs`, never against GitHub; the `GET` and the diff were run against the live repository.
