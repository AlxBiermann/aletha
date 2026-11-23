---
covers:
  - "packages/core/src/correction-proposal*"
  - "packages/core/src/correction.ts"
  - "packages/cli/src/correct/propose*"
  - "packages/cli/src/correct/index.ts"
last_verified: 2026-11-23
status: verified
---

# correct-propose

## Sub-features

- `correct propose <file> [--file <queue>]` validates one class proposal, by convention
  `.trellis/proposals/<class>.json`; `<file>` and `--file` are relative to the working directory,
  the queue defaults to `.trellis/corrections.jsonl` at the git repository root (a missing queue
  is empty). It reads git only (`rev-parse`, `merge-base --is-ancestor`), writes nothing and never
  runs `check.command` or `check.setup`.
- The file is JSON, schema 1, strict at every level (an unknown key is named with its path,
  `(root)` for the top level): `class` (kebab-case, not `unclassified` or `dismissed`), `level`
  (`architecture`, `type`, `lint`, `ci`, `test`; no `doc`), `sources` (non-empty, no string twice),
  `failsAt` (`commit`: 40 or 64 lowercase hex digits; `source`), `check` (`command`; `files`, may
  be empty, no path twice; `setup` or null; both commands non-blank, one line, no NUL) and `rule`
  (non-blank). Problems with the file itself exit 1 before git is asked, each with its own message:
  a missing file `correct propose: cannot read <file>: no such file`, invalid JSON
  `correct propose: <file> is not valid JSON (…)`, a schema problem
  `correct propose: <file> is invalid; check not run`, one `<key path>: <message>` line per key
  and a `fix:` line. An invalid queue exits 1 the way the other `correct` commands name it.
- Then every problem is named at once, after `correct propose: <file>: <class> refused; check not run`
  and before a `fix:` line, exit 1: `sources.<i>: <s> is the source of no queue entry` or
  `… is queued as <classes>, not <class>`; `class: <class> is enforced already: the entry from <s> has rule "<r>", not null or the proposal's "<rule>"`;
  `sources: <n> occurrence(s) (<keys>) of <class> in the queue; a proposal needs at least 2 distinct occurrences (…)`;
  `failsAt.source: <s> is not one of sources`; `failsAt.commit: <sha> is not a commit of this repository`,
  `… is not a commit but an object pointing to commit <sha>; cite that` (an annotated tag),
  `… is HEAD itself, not a strict ancestor of HEAD` or `… is not a strict ancestor of HEAD`;
  `check.files.<i>: <path>` `is absolute; …`, `leaves the repository` (also through a symlinked
  directory), `is inside a .git directory, not the working tree` (a `.git` segment anywhere, in
  any case), `is reached through a symlink or in another case than on disk (<path on disk>)`,
  `is not a regular file in the working tree` (missing, a directory, a symlink) or
  `names the file of check.files.<j>` (the same path after normalizing).
- Occurrences: the cited sources queued with the class, counted by `distinctOccurrences`, the same
  function `report` counts with. An issue or pull request URL with any fragment or path after the
  number is `<owner>/<repo>#<n>`; a review record finding is its ticket; a commit or blob URL, a
  bare SHA or `<sha>:<path>:<line>` is the commit; anything else is itself. Dates do not matter.
- Otherwise it prints
  `correct propose: <class>: <n> occurrences (<keys>); fails at <commit>, an ancestor of HEAD; check not run yet`
  and exits 0.

## How to get to it (user POV)

After the `correct` skill formed a class from at least two queue entries and wrote the check, it
writes `.trellis/proposals/<class>.json` and runs
`trellis correct propose .trellis/proposals/<class>.json` (during development
`node packages/cli/src/bin.ts correct propose …`). The user sees one line: the occurrences counted
and the failing commit accepted, or every problem with the key it belongs to. The worked example
of this repo: `node packages/cli/src/bin.ts correct propose fixtures/corrections/proposals/test-timeout-under-load.json --file fixtures/corrections/proposals/corrections.jsonl`
prints `2 occurrences (AlxBiermann/trellis#167, AlxBiermann/trellis#200)` and fails at
`e9d98eb…` (PR #202, before the fix `e5c5d8c`); `one-occurrence.json` (the queue as it was, #167
alone) is refused with `1 occurrence`, `doc-level.json` with `level`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs correct-propose`. It copies
`fixtures/corrections/proposals/repo/` (a queue with two `missing-evidence` pull requests, a
`wrong-layer` review comment and requested change of one pull request, a
`guard-parses-shell-loosely` class with one entry enforced by `hook:command-guard`, two
`unclassified` reverts, and `checks/evidence.mjs`) into a `trellis-verify-*` temp directory,
commits it with fixed dates and identity as `base`, a commit `side` on another branch and `head`
on `main`, writes ten proposals untracked under `.trellis/proposals/`, and asserts the exact
output and exit code of each: the valid proposal (2 occurrences, exit 0), a source not queued, a
foreign rule, the same class with the proposal's own rule (exit 0), two sources of one pull
request (`1 occurrence`), `failsAt` unknown, on `side` (`not a strict ancestor of HEAD`) and
`head` itself, a check file `../evidence.mjs`, and the reserved class `unclassified`. `report`
then prints exactly `missing-evidence 2` and the triage line, and git status (ignored and
untracked files included), every ref, `HEAD` and the queue's bytes are as before the runs.

## Gotchas

- Occurrences come from the source text only: a pull request and the issue it fixes, or a pull
  request and its merge commit, are two occurrences; `#<N>` (a review record without a GitHub
  `origin`) and `<owner>/<repo>#<N>` are two keys for one ticket. Collect with one remote setup
  per queue, as the `correct` feature's gotcha says.
- A SHA is recognised only at 40 or 64 hex digits; a short SHA is a source of its own.
- `failsAt.commit` must be in the local history: a shallow clone refuses a commit older than its
  depth as `not a commit of this repository`. CI's `gate-exec` checks out with `fetch-depth: 0`.
- The proposal's `rule` may already sit on entries of the class: a proposal stays valid after its
  correction shipped and the entries got that rule.
- `packages/cli/src/correct/index.ts` registers every `correct` subcommand: a change to another
  one's options (as #298's `collect --github`) drifts this map; drive `correct-propose` again. The
  entries `collect --github` queues link to a pull request (`…/pull/<n>`, `…#pullrequestreview-…`,
  `…#discussion_r…`), so on github.com all GitHub signals of one pull request are one occurrence;
  links of a GitHub Enterprise Server snapshot are each an occurrence of their own.
