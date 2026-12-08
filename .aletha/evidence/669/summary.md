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

- The hook trusts the local `refs/remotes/origin/main`, as the ticket specifies. A process that moves that ref by hand (`git update-ref`) skips the gate for a tag on any commit. Not changed here: on GitHub a tag runs only `.github/workflows/release.yml`, whose first step `node tools/ci/release-version.mjs` fetches `origin/main` itself and refuses a tagged commit that is not on it before anything is built, and a tag merges nothing. Asking the remote (`git ls-remote`) instead would add a network round trip to every tag push and depart from the ticket's design; a follow-up ticket can do it if the owner wants.

## Untested until merge

The hook in a real `git push origin v<version>` against GitHub: the tests feed the hook the same stdin lines git does, in a scratch repository.
