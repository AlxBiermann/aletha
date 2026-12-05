## Summary

Since the repository is public, GitHub's default policy blocks `pull_request_target`, and `protected-paths` ended in `startup_failure`; you allowed it by hand with the Actions policy `protected-paths judge`. This PR puts that policy under version control: `.github/repo-settings.json` declares it, and `node tools/setup/github.mjs` checks it with your other repository settings and can create or repair it with `--apply`. A read-only run of `node tools/setup/github.mjs` against the live repository printed `setup: in sync`. It needs your merge because `tools/` and `.github/` are protected paths.

## Changes

- `.github/repo-settings.json` gets the section `actions_policy`, in GitHub's REST body shape: name `protected-paths judge`, enforcement `active`, the workflow path `.github/workflows/protected-paths.yml` and one rule that allows only the event `pull_request_target`, with no actor restriction.
- `node tools/setup/github.mjs` reads the repository's own policies (`GET …/actions/policies?has_parents=false`) and then the one with that name. It reports a difference when the policy is missing, is not `active`, targets other workflows (another path, or no path condition, which means every workflow) or allows other events or rules. GitHub's key order and the order of event names do not count as differences.
- `--apply` creates a missing policy with `POST …/actions/policies` and brings a differing one back with `PUT …/actions/policies/{id}`, both sending the declared section. It then reads the state again, as it does for the other settings.
- `--offline-check` rejects an `actions_policy` with a missing or unknown key, or an unknown enforcement, and names the key.
- `docs/architecture/code-owner-enforcement.md` explains why `protected-paths` keeps `pull_request_target`: it runs only the base branch's code and never checks out the PR's code. It also says that a public repository needs this policy since GitHub's default policy took effect on 2026-12-02.
- The checks of the settings file moved from `tools/setup/github.mjs` to the new `tools/setup/expected.mjs` without any change in behavior.

## After merge

- Run `node tools/setup/github.mjs` in your own terminal; it should print `setup: in sync`. If it lists `actions_policy` lines, run `node tools/setup/github.mjs --apply`.

## Risks and deviations

- New file outside Scope: `tools/setup/expected.mjs`. `tools/setup/github.mjs` was at 397 of the ratchet's 400 code lines, and the policy needs more lines than that. So the settings file's shape, its checks, `parseRepoSettings` and `readExpected` moved to the new file unchanged, and the test now imports them from there.
- Diff checks now compare every setting as canonical JSON instead of with `!==`. For the existing settings, which are booleans and strings, the result is the same.
- Other Actions policies in the repository are neither compared nor changed. If a policy were renamed in the UI, the check would report it as missing, and `--apply` would create a second one.

## Untested until merge

- The two writes (`POST` and `PUT …/actions/policies`) ran only against the stub in `tools/setup/github.test.mjs`, never against GitHub. It is still unverified whether GitHub's `PUT` replaces the rules list rather than merging it. The GET reads and the in-sync diff were run against the live repository.
