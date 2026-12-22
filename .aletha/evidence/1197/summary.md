## Summary

Merge this PR: it closes six CLI issues (#995, #997, #648, #649, #591, #1096) in one batch.
`aletha level` can now judge "required checks active" by what GitHub really requires, and prints
its result as JSON. Rust repositories get a rule that counts code hidden from clippy, and a lint
turned on in a workspace member's `Cargo.toml` is admitted with that change. Drives work behind a
sandbox proxy. A feature map can hold a small state machine that `aletha map states` checks. One
result can change: with a fresh GitHub snapshot, a repository whose default branch requires no
check no longer meets "required checks active".

## Changes

- #995: the rule `rust/no-clippy-bypass` reports `cfg` and `cfg_attr` attributes that hide or swap
  code under clippy, and `#[clippy::cognitive_complexity = "…"]`.
- #997: `ratchet check --admit-new-rules-if-changed` takes `':(glob)**/Cargo.toml'`; the clippy row
  that `aletha init` writes uses it. Paths without `:(glob)` stay literal.
- #648: `aletha metrics fetch` makes three more calls and stores which checks the default branch
  requires; `aletha level --github <file>` judges by them and names each check and its source.
- #649: `aletha level --format json` prints the evaluation behind the text, with a schema in `core`
  and cases to copy in `fixtures/level/json/`.
- #591: `aletha verify doctor`, `drive` and `cleanup` pass the proxy and CA variables on. A proxy URL
  with a user name or password is left out, and one line names the variable.
- #1096: `aletha map states <map.md>` checks the `aletha-states` block of a feature map and prints
  counts, a Mermaid diagram or the shortest path to a broken rule. `map lint` and `verify lint`
  report the same faults.
- #1096: `hook-stop.md` holds the first model. A test compares its eight edges with the real stop
  guard and replays the early release of #343.

## After merge

none

## Risks and deviations

- #648, conservative reading: when the snapshot says that no check is required, the criterion is
  open even if a workflow file exists. A repository can drop from level 1 this way. Without a
  snapshot, or when GitHub hid a rule source from the token and the rest requires none, the workflow
  files decide as before, and the line now says so.
- #591, conservative reading: the issue calls none of the variables a secret, but a proxy URL can
  hold a password and a drive's output becomes evidence. So a proxy URL with credentials is not
  passed, and a sandbox that needs one has to offer a proxy address without them.
- #591: with `HTTP_PROXY` set, `NO_PROXY` must name `127.0.0.1` and `localhost` for clients a driver
  starts itself: curl, or Playwright's `connectOverCDP` on an `http:` address. `aletha drive web open`
  and `attach` work without it. Before, the variable never reached the drive. The docs say it; the
  runner does not add it.
- #591: Node's own `fetch` reads the proxy variables only with `NODE_USE_ENV_PROXY=1`, which the
  issue does not list, so it is not passed.
- #997: `**/Cargo.toml` also matches vendored crates and crates outside the workspace. All of them
  are protected paths, so a human merges such a change. Existing repositories keep the root manifest
  alone until `aletha update` proposes the new row. A listed path that starts with `:` and is no
  `:(glob)` is now refused.
- #995: the rule reports more than the issue's examples: `clippy` inside any `not(…)`, such as
  `not(any(clippy, test))`, and a `cfg_attr` on `clippy` that applies `cfg` or `path`.
- Files outside the ticket's first Scope, added to it: `packages/cli/src/github/client.ts` (a
  refusal carries GitHub's status), the maps that cover it, two files split off `feature-map.ts` and
  the API stub of `fetch.test.ts` for the size limits, and `.aletha/baseline.json`, where one
  measured length went down. Two protected paths were added later: the command page
  `docs/site/cli.html`, and `tools/ci/metrics-fetch.test.mjs`, whose stub API now answers the three
  new calls. The wrapper it tests is unchanged.

## Untested until merge

- That the Actions token's `contents: read` may read classic protection at `/branches/<branch>`, and
  the rulesets of a private repository. Both were read with a user's login only. If the token may
  not, the daily metrics run goes on, records the source as unread and says so in its output.
