# Propose a class and file its correction ticket

`trellis correct report` lists every class with at least two distinct occurrences and no `rule`.
For each one, write a proposal, prove it with `trellis correct propose`, and file one `correction`
ticket. The CLI validates; the class, the level, the commit and the check are your judgment.

## Write the proposal

Write `.trellis/proposals/<class>.json` (format: `docs/architecture.md`, "Correction loop"):

    {
      "schema": 1,
      "class": "test-timeout-under-load",
      "level": "ci",
      "sources": ["https://github.com/AlxBiermann/trellis/issues/167", "https://github.com/AlxBiermann/trellis/issues/200"],
      "failsAt": { "commit": "e9d98ebcfe3adbb1d8aa9a404d562adddcfcc4eb", "source": "https://github.com/AlxBiermann/trellis/issues/167" },
      "check": { "command": "grep -Eq 'testTimeout: *[A-Za-z0-9_]+' vitest.config.ts", "files": [], "setup": null },
      "rule": "vitest.config.ts"
    }

- **Sources**: the queue entries of the class, by their `source` (`jq -r 'select(.class == "<class>") | .source' .trellis/corrections.jsonl`).
  Two comments on one pull request are one occurrence; cite at least two incidents.
- **Commit to cite** (`failsAt.commit`, the full SHA): a commit of `main` where the mistake is in
  the tree, before `HEAD`. Usually the merge of the branch where the mistake was made, or the
  parent of the commit that fixed it (`git rev-parse <fix>^`). `failsAt.source` is the occurrence
  it belongs to.
- **Level**: the highest that works, as the `correct` skill orders them: `architecture` (one
  owner, the wrong import fails), `type`, `lint`, `ci`, `test`. Prose is no level: a class only
  prose can address stays in the queue.
- **Check**: one shell line that exits non-zero when the mistake is present and 0 when it is not,
  and that needs nothing outside its copy. It runs in a temporary copy without `.git` and without
  `node_modules`, with a cut-down environment (no tokens, no `GIT_*`). Files the check brings
  along (a new lint rule, a test, a script) go into `check.files`: they are copied over the cited
  commit, nothing else is. A check that needs dependencies installs them in `setup`; in this repo
  `pnpm install --frozen-lockfile --offline --ignore-scripts`.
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
`fixtures/corrections/proposals/misfiled-flake.json`). `--transcripts <dir>` keeps both runs'
full output; `--no-run` validates the file without running anything.

## File the correction ticket

One Ready ticket per class, labelled `correction`:
`node tools/ticket.mjs new <file> --status Ready --label correction` (without `--status` it lands
in Backlog). Its body:

- **Goal**: the class, its occurrences (the keys `propose` printed), the level, the commit cited
  and what the check enforces from then on.
- **Scope**: `.trellis/proposals/<class>.json`, every file in `check.files` and where the check
  is wired in (gate config, lint config, test), and `.trellis/corrections.jsonl` (the entries'
  `rule`).
- **First proof criterion**:
  `node packages/cli/src/bin.ts correct propose .trellis/proposals/<class>.json` exits 0 with
  output matching `fails at <commit>: exit [1-9]`.

The proposal file is outside `agentPaths`, so the correction PR waits for the owner: merging it
accepts the proposal, closing it rejects it.
