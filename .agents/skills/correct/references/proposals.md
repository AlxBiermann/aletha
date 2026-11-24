# Propose a class and file its correction ticket

For each class `trellis correct report` prints, write a proposal, prove it with
`trellis correct propose`, and file one `correction` ticket. The CLI validates the file, counts the
occurrences and runs the check; the class, the level, the commit and the check are your judgment.
Worked examples from a real triage of this repository: `fixtures/corrections/walkthrough/`.

## Write the proposal

Write `.trellis/proposals/<class>.json` (format: `docs/architecture/correction-loop.md`):

    {
      "schema": 1,
      "class": "test-timeout-under-load",
      "level": "ci",
      "sources": ["https://github.com/AlxBiermann/trellis/issues/167", "https://github.com/AlxBiermann/trellis/issues/200"],
      "failsAt": { "commit": "e9d98ebcfe3adbb1d8aa9a404d562adddcfcc4eb", "source": "https://github.com/AlxBiermann/trellis/issues/167" },
      "check": { "command": "grep -Eq 'testTimeout: *[A-Za-z0-9_]+' vitest.config.ts", "files": [], "setup": null },
      "rule": "vitest.config.ts"
    }

- **Sources**: the queue entries of the class the proposal rests on, by their `source` (`jq -r 'select(.class == "<class>") | .source' .trellis/corrections.jsonl`).
- **Commit to cite** (`failsAt.commit`, the full SHA): a commit where the mistake is in the tree.
  `failsAt.source` is the occurrence it belongs to. On `main`: usually the merge of the branch
  where the mistake was made, or the parent of the commit that fixed it (`git rev-parse <fix>^`).
- **A finding fixed before merge**: a review finding resolved `fixed` was corrected on its
  ticket's branch, so no commit of `main` holds it. Cite the branch commit the review saw, with
  `"pullRequest": { "number": <n>, "bundle": ".trellis/proposals/<class>.bundle" }`. GitHub keeps
  `refs/pull/<n>/head` after the branch is deleted; CI cannot fetch it, so the proposal carries a
  git bundle of the pull request's commits (at most 1 MiB). Make it in a temporary bare
  repository, never in the worktree's `.git`:

      t=$(mktemp -d); git init -q --bare "$t"
      git -C "$t" fetch -q https://github.com/<owner>/<repo>.git main:base refs/pull/<n>/head:refs/pull/<n>/head
      git -C "$t" bundle create "$PWD/.trellis/proposals/<class>.bundle" refs/pull/<n>/head ^base
      rm -rf "$t"

  `^base` leaves out everything on `main`: the bundle holds the pull request's own commits, and
  its prerequisites are commits of `main`. `propose` reads the bundle into a temporary repository,
  never into this one, and checks offline that the cited commit is in the bundle's
  `refs/pull/<n>/head`, not on `HEAD`, shares history with it, and that `HEAD` holds the squash
  merge `… (#<n>)` closing the review record's ticket. It cannot tell whether the bundle's commits
  were ever on GitHub: it prints `compare: git bundle list-heads <bundle> refs/pull/<n>/head` and
  `compare: git ls-remote origin refs/pull/<n>/head`, which the owner runs before merging. Worked
  example: `fixtures/corrections/walkthrough/detector-misses-equivalent-form.json` cites `59ccd5a`
  of PR #100 from `pr-100.bundle` (`4eec6e1..refs/pull/100/head`; `4eec6e1` is where the branch
  left `main`).

- **No commit holds it**: when neither `main` nor a pull request branch held the mistake, there
  is nothing to cite yet and the class waits in the queue.
- **Level**: the highest that works, as the `correct` skill orders them: `architecture` (one
  owner, the wrong import fails), `type`, `lint`, `ci`, `test`. Prose is no level: when only
  skill text can hold the rule, file a chore ticket that writes it and sets the entries' `rule`
  to that file, and write no proposal.
- **Check**: one shell line that exits non-zero when the mistake is present and 0 when it is not,
  and that needs nothing outside its copy. It runs in a temporary copy without `.git` and without
  `node_modules`, with a cut-down environment (no tokens, no `GIT_*`). Files the check brings
  along (a new lint rule, a test, a script) go into `check.files`: they are copied over the cited
  commit, nothing else is. A check that needs dependencies installs them in `setup`; in this repo
  `pnpm install --frozen-lockfile --offline --ignore-scripts --trust-lockfile`. Offline, pnpm's
  supply-chain check needs registry metadata that CI's `gate-exec` does not have, and the
  lockfile of a commit on `main` is trusted; without `--trust-lockfile` the setup passes on your
  machine and fails in CI. The packages of the cited commit's lockfile must be in the store.
- **Rule**: what the entries' `rule` becomes once the check ships, for example `gate:lint` or the
  file that holds the check.

## Prove it

    node packages/cli/src/bin.ts correct propose .trellis/proposals/<class>.json

It prints `fails at <commit>: exit <n>`, `passes on the working tree: exit 0` and
`correct propose: <class>: valid`. Every refusal names the cause, shows the last 40 lines of the
run that decided it, and ends with a `fix:` line. When the check exits 0 at the commit you cite,
it does not find the mistake there: correct the check, add its files, or cite another commit. If
the occurrence is a different mistake, give its entry another class (#210 was filed as
`test-timeout-under-load` but was a signal handler installed late; see
`fixtures/corrections/proposals/misfiled-flake.json`). `--no-run` validates the file without
running anything.

A valid result is not yet the proof you need: `propose` sees only the exit code at the commit.
Keep both runs' output with `--transcripts "$(mktemp -d)"` (outside the worktree, or `ship`
refuses the untracked files) and read `fails-at.txt`: the check must fail because of the mistake.
Two kinds fail at any earlier commit and prove nothing, although `propose` accepts them: a check
that fails because a file it reads or imports did not exist yet, and a check that looks for the
fix's own text (a name or string the fix added). The walk-through's
`decision-from-pr-side-input.json` is the second kind: it greps for `basePolicy()`, which the fix
of #42 introduced. Test behaviour instead: feed the mistake's input and assert the outcome.

## File the correction ticket

One Ready ticket per class, labelled `correction`:
`node tools/ticket.mjs new <file> --status Ready --label correction` (without `--status` it lands
in Backlog). Its body:

- **Goal**: the class, its occurrences (the keys `propose` printed), the level, the commit cited,
  what the check enforces from then on, and the content of the proposal and of every file in
  `check.files`.
- **Scope**: `.trellis/proposals/<class>.json`, its `<class>.bundle` when it cites a pull request
  commit, every file in `check.files` and where the check is wired in (gate config, lint config,
  test), and `.trellis/corrections.jsonl` (the entries' `rule`).
- **First proof criterion**:
  `node packages/cli/src/bin.ts correct propose .trellis/proposals/<class>.json` exits 0 with
  output matching `fails at <commit>: exit [1-9]`.
- **Blocked by**: the triage ticket that classified the entries, while its queue is not on
  `main`: `propose` reads the sources from the queue.

The correction ticket commits the proposal, its bundle and its check files: remove them from your
triage worktree before `ship`, or the triage PR waits for the owner too. `.trellis/proposals/` is
outside `agentPaths`, so the correction PR waits for the owner: merging it accepts the proposal,
closing it rejects it. For a pull request commit, the owner first runs the two `compare:` lines
`propose` printed; both must print the same commit.
