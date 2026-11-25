# Check runs: groups and the results file

PRD H-2 asks for three required checks on a pull request: guardrails, verify evidence and
feature-map lint. A gate has more rows than three, and a row's id is the repository's choice, so
the three are not derived from ids. First slice of #21 (#465): which rows form which result is
data in the gate config, and one run writes one file that says what each result is. Publishing
them as check runs (`aletha gate publish`) and the workflow that does it (`aletha gate workflow`,
#466) build on this file and are not part of it.

- **Groups are data.** A check of `.aletha/gate.json` may carry `"group"`: `guardrails`,
  `evidence` or `feature-map` (`GATE_GROUPS` in `packages/core/src/gate-group.ts`, in this order
  everywhere; the published name is `aletha/<group>`). A check without `group` belongs to none of
  the three and still decides the gate's exit code. This repository's own `.aletha/gate.json` gets
  its `group` keys in #470: the vendored bundle refuses unknown keys until a promote carries this
  schema.
- **Only static checks have a group.** `parseGateConfig` refuses a group on a check whose phase
  is `exec`, which a `run` check without `"phase": "static"` is. The groups are judged in the job
  whose results file becomes the check runs, and that job judges another tree
  (`gate run --phase static --root <pr>`, [gate-runner.md](gate-runner.md)): it must never run
  the judged tree's code. Refusing the key in the schema, instead of dropping such a check at run
  time, means no config exists in which a required result depends on a check that job cannot run.
- **One conclusion per group, fail closed** (`groupConclusion`). `neutral`: the config has no
  check in the group. `success`: every check of the group ran green in this run. Else `failure`:
  a check is red (also one the budget left unrun), was not selected (`--only`, `--phase`), or was
  skipped (`--changed` found none of its files changed). A check that was not judged never counts
  as green, so a narrowed run cannot publish a green result for the whole group. The gate's exit
  code is unchanged by all this: it still counts a skip as green and knows nothing of groups.
- **The results file.** `aletha gate run --results <file>` writes, after the checks, green or
  red: `schema` 1; `head`; `config`; `green`; `checks` (each selected check with status, seconds,
  group, a skip's reason, a red check's report lines); `groups` (the three, each with its
  conclusion, all its checks of the config, and those the run did not select as `missing`). The
  schema and the builder are pure functions in `packages/core/src/gate-result.ts`; the file
  system and git are in `packages/cli/src/gate/run-result.ts`. Without the flag nothing is
  written, and with it the report, stderr and the exit code are byte for byte the same.
- **What the file binds the verdict to.** `head` is the commit that was judged: `HEAD` of the git
  work tree whose top level is the judged tree (`--root`, else the working directory), read
  before the first fix or check, so nothing the run starts moves it, and without the caller's
  `GIT_DIR` and its kin. It is `null` when the judged tree is no work tree, has no commit, or
  lies below a work tree's top level: the commit of a repository around the judged directory is
  not the commit of what was judged, and a reader that publishes for a commit must refuse `null`.
  The runner does not look for uncommitted changes: whoever publishes the file for a commit
  judges a clean checkout of it, which a CI job's checkout is. `config` is the path as given and
  the sha256 of the bytes that were parsed, so a reader can tell that the verdict was reached
  with the default branch's config and not with one from the pull request.
- **No stale and no half file.** An existing `<file>` is removed before anything else, also
  before the flags are read, so a run that is refused (an invalid config, an unknown `--only` id
  or `--phase`, a bad `--budget`, a missing directory for the file) leaves none: a later step can
  never read the verdict of an earlier run. The gate config itself is refused as `<file>`. The
  file is written to a new file with a random name beside it and renamed, so a reader sees no
  file or the whole one, and a link a check left at the name is replaced, never written through.
  `<file>` resolves against the working directory, the judge, never against `--root`: under
  `--root` the judged tree is not where its own verdict lands.
- **A reader recomputes.** `parseGateResult` is a strict schema, and it refuses a file whose
  stored `green` or group conclusions differ from what the file's own `checks`, `groups[].checks`
  and `groups[].missing` imply, a group order other than `GATE_GROUPS`, a check with a result
  that its group does not list, a check of a group with neither a result nor a `missing` entry,
  and an id listed twice. The publishing command reads the file through it, so a file edited
  between the run and the publication is refused where its parts disagree. It is no signature:
  whoever can write the file can write a consistent one. In the workflow a repository installs
  the run and the publication are two jobs, so that the token that writes check runs never
  meets the judged tree; the publishing job then trusts a file the judging job wrote
  ([gate-workflow.md](gate-workflow.md), "Still exposed").

Feature map `gate-run`.
