## Summary

The ticket asked that the pre-push hook stop trusting the local `refs/remotes/origin/main` when it skips the gate for a tag push, because anyone in the checkout can move that ref (#713). After this change the hook asks the push destination itself, with `git ls-remote`, whether its `main` holds the tagged commit; only then does the tag push skip the gate. When the remote cannot be asked, the gate runs. A push that carries a tag costs about half a second more; every other push behaves as before.

## Changes

- `.githooks/pre-push` skips the gate for a pushed tag only if its commit (an annotated tag counts by the commit it points at) is an ancestor of the `main` that `git ls-remote "$2" refs/heads/main` reports, `$2` being the location git pushes to; the local `origin/main` plays no part.
- The remote is asked once per push and only when the push carries a tag; the call runs before the hook unsets the App credentials, so it uses the push's own.
- When `ls-remote` fails (offline, unreachable), the remote has no `main`, or its `main` is a commit the checkout does not have, the hook runs the whole gate.
- A push to `main` is still refused first; branch pushes run the gate and deletions none, as before.
- `tools/hooks/pre-push.test.mjs` now uses a local bare repository as the destination (no network) and covers a forged `origin/main`, an unreachable destination, one without `main`, and one whose `main` is not in the local store.
- `AGENTS.md` (one rule-table row), `docs/architecture/one-command.md` and `docs/architecture/release.md` say the suite runs before every push that publishes commits and describe the remote check.

## After merge

none

## Risks and deviations

- If the checkout has not fetched the remote's newest `main`, a tag on a commit below it still skips the gate only when that `main` commit is in the local object store; otherwise the gate runs (fetch, then push again). This fails closed by design.

## Untested until merge

The hook in a real `git push origin v<version>` against GitHub over HTTPS with the App's credentials: the tests run `ls-remote` against a local bare repository.
