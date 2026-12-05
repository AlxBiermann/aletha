## Summary

Since the repository is public, GitHub's default policy blocks `pull_request_target`, and `protected-paths` ended in `startup_failure`; you allowed it by hand with the Actions policy `protected-paths judge`. This PR puts that policy under version control: `.github/repo-settings.json` declares it, and `node tools/setup/github.mjs` checks it with your other repository settings and can create or repair it with `--apply`. A read-only run of `node tools/setup/github.mjs` against the live repository printed `setup: in sync`. It needs your merge because `tools/` and `.github/` are protected paths.

## Changes

- `.github/repo-settings.json` gets the section `actions_policy`, in GitHub's REST body shape: name `protected-paths judge`, enforcement `active`, the workflow path `.github/workflows/protected-paths.yml` and one rule that allows only the event `pull_request_target`, with no actor restriction.
- `node tools/setup/github.mjs` reads every policy of the repository in full (`GET …/actions/policies?has_parents=false`, then each by id), because the list leaves out conditions and rules. It reports a difference when the policy with that name is missing, is not `active`, targets other workflows (another path, or no path condition, which means every workflow) or allows other events or rules. GitHub's key order and the order of lists (events, paths, rules) do not count as differences.
- It also reports, as a difference, every other active repository policy that applies to `protected-paths.yml` (its path, a matching glob such as `**` or `**/*.yml`, `~ALL`, an empty include or no condition, minus its excludes), unless all its rules restrict events and allow `pull_request_target`. GitHub applies every matching policy, so such a policy could still block the event. `--apply` does not touch it, so the run ends with exit 1 and names it for you to change or delete by hand.
- `--apply` creates a missing policy with `POST …/actions/policies` and brings a differing one back with `PUT …/actions/policies/{id}`, both sending the declared section. It then reads the state again, as it does for the other settings.
- `--offline-check` rejects an `actions_policy` with a missing or unknown key, an unknown enforcement, no workflow path or an empty one in `include`, or no rule. It also rejects a rule that is not a `restrict_action_events` or `restrict_actions_actors` object, a rule with any key besides `type` and `parameters`, and an empty `allowed_events`/`allowed_actors` list. Each event must be one of GitHub's event names, and each actor needs an integer `id` and a known `type`. The error names the key.
- `docs/architecture/code-owner-enforcement.md` explains why `protected-paths` keeps `pull_request_target`: it runs only the base branch's code and never checks out the PR's code. It also says that a public repository needs this policy since GitHub's default policy took effect on 2026-12-02.
- The checks of the settings file moved from `tools/setup/github.mjs` to the new `tools/setup/expected.mjs`. The existing checks behave as before; the policy checks above are new.

## After merge

- Run `node tools/setup/github.mjs` in your own terminal; it should print `setup: in sync`. If it lists `actions_policy.…` lines or `actions_policy: live none`, run `node tools/setup/github.mjs --apply`. If it lists `actions_policy: policy "<name>" (id <n>) also applies to …`, change or delete that policy under Settings → Actions → Policies.

## Risks and deviations

- Two new files outside Scope:
  - `tools/setup/expected.mjs`: `tools/setup/github.mjs` was at 397 of the ratchet's 400 code lines, so the settings file's shape, its checks, `parseRepoSettings` and `readExpected` moved there, and the test imports them from there.
  - `tools/setup/other-policies.mjs`: the check for other policies would have pushed `github.mjs` past the limit again.
- Diff checks now compare every setting as canonical JSON (sorted keys, every list sorted) instead of with `!==`. For the existing settings, which are booleans and strings, the result is the same.
- Another active policy over `protected-paths.yml` is reported but never changed by `--apply`. Only repository policies are read (`has_parents=false`); organization or enterprise policies, which a user-owned repository does not have, would go unnoticed.
- Globs are matched with `tools/lib/glob.mjs`, so `**` and `*` cross `.github`. GitHub's matcher may still differ in edge cases. Where they could differ, the check fails closed: case is ignored for includes and kept for excludes, and an include with `{`, `}`, `[`, `]` or `!`, which that matcher does not read, counts as a match.
- If our policy were renamed in the UI, the check would report it as missing, and `--apply` would create a second one.

## Untested until merge

- The two writes (`POST` and `PUT …/actions/policies`) ran only against the stub in `tools/setup/github.test.mjs`, never against GitHub. It is still unverified whether GitHub's `PUT` replaces the rules list rather than merging it. The GET reads and the in-sync diff were run against the live repository.
