## Summary

The ticket asked that pushing a release tag no longer runs the whole gate when the tagged commit is already on `main`, so `git push origin v0.1.0` works without `--no-verify`. After this change the pre-push hook skips the gate for a tag whose commit is an ancestor of your local `origin/main`. Every other push behaves as before: branch pushes and tags on other commits run the gate, and a push to `main` is refused.

## Changes

- `.githooks/pre-push` runs no gate for a pushed ref under `refs/tags/` whose commit (an annotated tag counts by the commit it points at) is an ancestor of `refs/remotes/origin/main`.
- A tag on a commit that `origin/main` does not hold, or a repository without `origin/main`, still runs the gate; so does a push of a tag on `main` next to a branch or a tag on a commit outside `origin/main`.
- A push to `main` is still refused before anything else, a tag next to it included; deletions still run no gate.
- New `tools/hooks/pre-push.test.mjs` runs the hook in a scratch repository per test, with a stand-in gate and `origin/main` set by hand: no network, no remote.
- `docs/architecture/release.md` describes the tag push and the hook, and that a stale `origin/main` makes the gate run (fetch first).

## After merge

none

## Risks and deviations

- The hook trusts the local `refs/remotes/origin/main`, as the ticket specifies. Anyone who can run git in the checkout can point that ref at any commit (`git update-ref refs/remotes/origin/main HEAD`, or `git fetch . +HEAD:refs/remotes/origin/main`, which the command guard allows) and then push a tag on that commit without the gate. Nothing on GitHub makes up for this: `release.yml` runs the release check from the tagged commit itself, so a commit that edits that check is not refused. #713 tracks closing it (a guard rule, or asking the remote with `git ls-remote`).

## Untested until merge

The hook in a real `git push origin v<version>` against GitHub: the tests feed the hook the same stdin lines git does, in a scratch repository.
