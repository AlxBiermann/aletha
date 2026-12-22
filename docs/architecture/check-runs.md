# Check runs: groups and the results file

PRD H-2 asks for three required checks on a pull request: guardrails, verify evidence and
feature-map lint. A gate has more rows than three, and a row's id is the repository's choice, so
the three are not derived from ids. First slice of #21 (#465): which rows form which result is
data in the gate config, and one run writes one file that says what each result is. Publishing
them as check runs (`aletha gate publish`, #467) is the section "Publishing" below; the workflow
that runs both (`aletha gate workflow`, #466) is [gate-workflow.md](gate-workflow.md).

- **Groups are data.** A check of `.aletha/gate.json` may carry `"group"`: `guardrails`,
  `evidence` or `feature-map` (`GATE_GROUPS` in `packages/core/src/gate-group.ts`, in this order
  everywhere; the published name is `aletha/<group>`). A check without `group` belongs to none of
  the three and still decides the gate's exit code. This repository's own `.aletha/gate.json`
  carries its `group` keys since #470 (section "This repo" below).
- **Only static checks have a group.** `parseGateConfig` refuses a group on a check whose phase
  is `exec`, which a `run` check without `"phase": "static"` is. The groups are judged in the job
  whose results file becomes the check runs, and that job judges another tree
  (`gate run --phase static --root <pr>`, [gate-runner.md](gate-runner.md)): it must never run
  the judged tree's code. Refusing the key in the schema, instead of dropping such a check at run
  time, means no config exists in which a required result depends on a check that job cannot run.
- **One conclusion per group, fail closed** (`groupConclusion`). There are two. `success`: the
  group has a check, and every check of it ran green in this run. Else `failure`: the config has no
  check in the group, a check is red (also one the budget left unrun), was not selected (`--only`,
  `--phase`), or was skipped (`--changed` found none of its files changed). A check that was not judged never counts
  as green, so a narrowed run cannot publish a green result for the whole group. The gate's exit
  code is unchanged by all this: it still counts a skip as green and knows nothing of groups.
- **An empty group is a failure, never `neutral` (#1200).** By GitHub's documentation of protected
  branches a required check is satisfied by `success`, `skipped` and `neutral`, so a required
  `aletha/evidence` that was `neutral` would have let a pull request merge that nothing had judged
  (read there on 2026-12-21; not tried on a pull request). The check run of an empty group is titled
  `no check in group <group>`, and its summary names the rows to add to `.aletha/gate.json`. It also
  says that the pull request that adds them is still judged by the default branch's config, so that
  one stays red and a human merges it. `parseGateResult` refuses a file that claims any other
  conclusion for the group. The schema number of the results file stays 1: one run of one CLI
  version writes the file and reads it, and none is kept.
- **A repository set up by 0.1.0** has a gate config without any group and without an `evidence`
  row. 0.1.0 published all three check runs as `neutral`. The first pull request judged by a newer
  CLI gets three failures, each with its row. 0.1.0 also wrote no `.aletha/installed.json`, so
  `aletha update` cannot tell its files from edited ones and keeps them. It says so, names each
  missing group with the row to add, and `update --check` stays red until every group has a check.
  The way out it prints: move the kept files out of the repository, run `aletha init`, and put own
  edits back by hand; or add the rows by hand. `aletha init` alone prints the missing groups as next
  steps too ([init-gate.md](init-gate.md), "The published check of a row"). Repair the config in the
  pull request that upgrades the CLI. Which CLI judges that one depends on how the workflow starts
  it: as a dependency of the default branch it is still 0.1.0, which publishes `neutral` once more;
  pinned in the workflow's command line it is the new one over the old config, which is red and
  needs a human merge. Neither was run on GitHub.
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

## Publishing

`aletha gate publish --results <file> --sha <commit> [--repo <owner/name>] [--api-url <url>]` (#467) turns a results file into three check runs on a commit. In the workflow a repository installs it is the last step of the job `publish`: the only step that is handed the token, on a file the job that read the pull request wrote. The body of each request is built by the pure `checkRunRequests` in `packages/core/src/check-run.ts`; the file system, the environment and the requests are in `packages/cli/src/gate/publish.ts`. Feature map `gate-publish`.

- **The API call.** One `POST /repos/{owner}/{repo}/check-runs` per group, in `GATE_GROUPS` order, each a finished check run: `name`, `head_sha`, `status: "completed"`, `conclusion`, and `output` with `title` and `summary`. `GithubApi.post` (`packages/cli/src/github/client.ts`) sends each once: a redirect is refused and nothing is retried. Not sent, and not part of the command: an update of an existing check run, annotations, an `in_progress` state, a `details_url`.
- **The permission and the token.** GitHub creates a check run only for a GitHub App's token; a workflow's `GITHUB_TOKEN` is one once the job has `permissions: checks: write`, and the command needs nothing else. The token is read from the environment (`GITHUB_TOKEN`, else `GH_TOKEN`), which in the installed workflow is the `env` of that one step. No option carries it, so it is never on a command line; it is never printed (a message of the API that echoes it shows `***`: the client blanks it before it cuts the message to 200 characters, so no part of it is left at the cut); it goes only into the `Authorization` header of requests to the origin of the API base. The base is `--api-url`, else `GITHUB_API_URL`, else `https://api.github.com`, https only (plain http on `127.0.0.1`, `localhost` and `[::1]`, for a stub); the repository is `--repo`, else `GITHUB_REPOSITORY`, and must read `<owner>/<name>`. The results file has no say in host, repository or commit.
- **The commit binding.** The commit is `--sha` (40 lower-case hex digits) and nothing else: not the runner's event file (`GITHUB_EVENT_PATH`) and not `GITHUB_SHA`, which on a pull request names the merge commit. The file's `head` must equal it, else `gate publish: the results judge <head>, not <sha>; nothing was published`, also for a `head` of `null`: a verdict never lands on a commit it was not computed for.
- **The file is untrusted input.** Code that got to run in the judging job can have written it, and what the artifact unpacks to at that path is that job's choice too. Each of these is refused before any request, with exit 1:
  - **What lies at the path.** Only a regular file is read. A symbolic link is not followed (looked at with `lstat`, then opened with `O_NOFOLLOW`, so one put there in between is refused by the open); a directory, a FIFO, a socket or a device is not read, and a FIFO does not block the open (`O_NONBLOCK`): `gate publish: results not a regular file: <file> is <what>`. This holds for the last component of the path. The directories above it are the workflow's own (`$RUNNER_TEMP/aletha-gate-results`, made by the download step), and no other entry of that directory is read: a missing file is `results not readable: <file> (ENOENT)`, whatever lies beside it.
  - **Size.** A file over 1 MiB (1048576 bytes) is refused by the size of the open file, before a byte is parsed: `gate publish: results too large: <file>: <n> bytes, at most 1048576`. No more bytes are read than that size, so a file that grows meanwhile is not followed.
  - **Schema.** Only what `parseGateResult` accepts is published: `gate publish: results invalid: <file>`, then one indented line per problem. A file that is not JSON gives `(root): not JSON` and none of its bytes (the parser's message would quote them). A problem line can hold text of the file (an unknown key), so each is printed as printable ASCII, cut to 200 characters, at most 20 of them, and without `##[`, which the Actions runner reads as a workflow command anywhere in a line. The runner's `::` form counts only at the start of a line, leading spaces aside, and every problem line starts with a key path of the schema or `(root)`, never with text of the file.
  - **List lengths.** `parseGateResult` compares the ids of a file's lists pairwise, and a file of 1 MiB can hold some 75,000 ids, which kept a reviewer's run busy for 42 seconds before anything was sent. So `checks`, `groups` and each group's `checks` and `missing` are refused above 2000 entries before the schema is applied (`<list>: more than 2000 entries`); a gate has tens of checks.
  - **Names.** The groups must be exactly the three of `GATE_GROUPS`, in that order, each named `aletha/<group>`; a fourth group, a missing one, another order or another name is `results invalid` (`parseGateResult` makes these refusals since #465). The request's `name` is built from `GATE_GROUPS`, never copied from the file.
- **What of the file reaches GitHub.** The ids of a group's checks (the schema bounds their alphabet to `a-z`, `0-9` and `-`; they are cut to 80 characters), their statuses as the fixed words `passed`, `failed`, `skipped` and `not run`, the conclusion, computed from those statuses again with `groupConclusion`, and the `lines` of the group's red checks. Those lines are the only free text. They stand inside a code fence, every backtick replaced by `'` (so they cannot close the fence and nothing of them is rendered as Markdown or HTML), control and format characters, line separators and lone surrogates replaced by a space (no escape sequence, no hidden reordering, one entry one line), each cut to 400 characters. The title is one line of at most 200 characters (`2 checks passed`; `1 of 2 checks failed: ratchet`; a check that was skipped or not run is named with that word; `no check in group feature-map`). The summary lists each check with its status, then each red check's lines; above 65535 bytes of UTF-8 (GitHub's limit is 65535 characters, and bytes are never fewer) it is cut at a line, an open fence is closed, and a closing note says so. Not sent: the file's `name`, `head`, `config`, `green`, a check's `seconds`, a skip's `reason`, and every check without a group.
- **What the refusals do not prevent.** A forged file that is consistent and names the right head commit is published as it is: three green verdicts for a red tree, or a red check's report of the forger's wording. The refusals bound what such a file can do (three check runs of fixed names on that one commit, bounded text inside a fence, no other host, repository or commit), not whether its verdicts are true; that rests on what the judging job executes ([gate-workflow.md](gate-workflow.md), "Still exposed").
- **The exit code, and a refused request.** `published aletha/<group>: <conclusion>` per created check run, and exit 0 when all three were created, whatever their conclusions: the job `judge` shows the gate's exit code, the job `publish` whether the verdicts arrived. A request GitHub refuses is printed as `gate publish: POST /repos/<owner>/<name>/check-runs: <status> <message>`, one that gets no answer as `… no response: <reason>` (the host was not reached) or `… <status> the response ended early: <reason>` (the connection ended while the answer was read), and the other groups are still sent: a check run that is missing leaves a required check pending, so one refusal must not withhold the other verdicts. These lines hold text the API sent, so they are printed like the problem lines above: printable ASCII, without `##[`. Then exit 1 with, after a 401 or 403, the access line once (`the token needs write access to Checks (in a workflow: permissions: { checks: write }); a pull request from a fork gets a read-only token`) and last `gate publish: not published: <names>`. Only a rate limit (429, or 403 with no requests left or a `retry-after`) ends the requests: it is printed with its reset time, and the groups not sent are named as not published. An answer that does not name the created check run (no numeric `id`), or that ended early, counts as not published, although GitHub may have created the check run; running the command again creates it anew.
- **Without a results file.** When the gate was refused (an invalid config, an unknown flag), `judge` writes no file and uploads nothing, so `publish` skips the download, and its publishing step finds no file and ends red. Nothing is published, so a required check stays pending rather than green.
- **Fork pull requests.** Their token is read-only whatever the workflow asks for: each of the three requests is refused with 403, the command names the access and exits 1, and no check run appears. A repository that requires the three check runs cannot merge such a pull request through the workflow alone; an App (Beta) removes the limit.
- **A second run on the same commit.** The command never looks for an existing check run and never updates one. Run again for the same commit (a re-run of the workflow, or a run after one that published only some groups), it creates the three check runs again, so the commit then carries two check runs of one name. By GitHub's documentation of check runs, the pull request shows the latest of a name and a required check takes that one; this was not run against GitHub.
- **Proven against a stub.** Nothing here calls GitHub. The driver `gate-publish` prints the workflow, takes the gate step and the publishing step from its text, runs them as Actions runs a step in two separate directories with a copied file as the artifact, and reads what a local stub received; the unit tests use a stub `fetch`. The first run on GitHub Actions is #470.

## This repo

Since #470 this repository publishes the three check runs on its own pull requests, in the shape
of the workflow a repository installs ([gate-workflow.md](gate-workflow.md)), inside
`.github/workflows/gate.yml`:

| Group         | Rows of `.aletha/gate.json`     | Check run            |
| ------------- | ------------------------------- | -------------------- |
| `guardrails`  | `lint`, `boundaries`, `ratchet` | `aletha/guardrails`  |
| `evidence`    | `evidence`                      | `aletha/evidence`    |
| `feature-map` | `feature-map`, `map-drift`      | `aletha/feature-map` |

`tools/gate/gate-json.test.mjs` pins this table; every other row has no group.

- **Job `gate`** (the required check, with the workflow's read-only token) keeps its static step
  as its verdict, which since #387 is the default branch's launcher too
  (`node base/tools/gate/launch.mjs --phase static --root pr`), so the verdict and the check runs
  come from one judge: `base/`'s bundle, config and Stage 0 scripts. The grouped rows run twice,
  once per step. After it, also when it was red, but only after a successful install
  and only on pull requests of this repository, the step `Check-run results` runs the default
  branch's launcher over the grouped rows (`node base/tools/gate/launch.mjs --phase static --only <grouped rows> --root pr --results "$RUNNER_TEMP/aletha-gate.json"`)
  with `continue-on-error: true`, so it never decides `gate`. The next step uploads the file as
  the artifact `aletha-gate-results-<attempt>`, also with `continue-on-error: true`, and the job
  hands over the upload's ID as its output `results-id`. This job
  loads the pull request's protected tool config and binaries, and code run there could write
  `$GITHUB_ENV` for every later step of the job, so it never gets a write permission.
- **Job `publish`** (`needs: gate`, also after a red `gate`; pull requests of this repository
  only) is the only job with `checks: write`. It checks out only the default branch, installs
  nothing, downloads the artifact by that ID into `$RUNNER_TEMP/aletha-gate-results`, and runs the
  default branch's bundle in the step `aletha gate workflow` prints, the only step that gets the token.
  The file is hostile input there ("Publishing" above). `tools/ci/check-runs-workflow.test.mjs`
  holds both jobs to this.
- **By ID, not by name (#1249).** Artifact names belong to the whole run, and `gate-exec` runs the
  pull request's tests and proofs in it: code there that gets the runner's runtime token can replace
  the artifact under its name. A replaced one has another ID, so the download fails instead of
  publishing three green check runs for a red tree. The other things a job can leave for a later one
  are caches and outputs. No job with a write permission restores a cache (`setup-node` runs with
  `package-manager-cache: false`, since it caches npm by itself). `evidence-link` reads one output,
  the page's URL, from which its script takes only the artifact's number. This rests on the sources
  of the pinned actions; a replaced artifact was not tried on GitHub.
- **No results file, or a bad one.** Without an ID the download is skipped and the publishing step
  finds no file, the download fails, or `gate publish` refuses the file: the job
  `publish` is red and no check run appears. Nothing is published as `failure` then: a verdict without a valid file would be the publisher's guess. A missing check run never counts
  as green. `publish` is no required check, so GitHub lets such a pull request merge, but
  `ticket.mjs ship` waits for every check of the pull request and stops on a red `publish`, as on
  any red check. After a red `publish` re-run all jobs of the run: a re-run of `publish` alone takes
  the same upload again.
- **A base without groups.** Rows and groups come from the default branch's `.aletha/gate.json`.
  Without one in a group its check run is `failure`, as "An empty group" above says; the vendored
  bundle has the rule since the promote of #1268 (`tools/lib/bundle-contract.test.mjs`).
- **A row that gets a group later.** The step names its rows in `--only`, in the workflow file, while
  the groups come from the default branch. A re-run of an older run keeps its old workflow file, so a
  row grouped since then is not selected there, and its group ends in `failure`. Merging `main` and
  pushing starts a run with the new list. This is why a promote changes no group by the way.
- **A branch that is no ticket branch.** The `evidence` row passes there with its reason,
  `evidence ok: branch "<branch>" is not <branchPrefix><N>-…`, so `aletha/evidence` is `success`:
  the check asks for the bundle of a ticket and such a branch has none.
- **Not on a push, a dispatch or a fork.** A push has no pull request to judge, and a fork's token
  cannot write checks.
- **Published, not required.** The ruleset on `main` requires `gate`, `gate-exec` and
  `workflow-lint` only. Requiring the three names is the owner's change to
  `.github/ruleset-main.json`, applied with `node tools/setup/github.mjs --apply`.
