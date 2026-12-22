# Security checks and required checks

- **Security checks: gate check or CI job.** A check belongs in the gate when it can hold in every
  session: offline, deterministic, dependency-free, fast (the stop hook and pre-push run the whole
  gate locally, possibly offline, within the PRD's 2-minute budget). It then runs in the required
  job `gate` too and needs no check context of its own. A check that needs the network or non-Node
  tooling is a CI job instead: `workflow-lint` in `.github/workflows/gate.yml`, `audit` in
  `.github/workflows/audit.yml`.
  - `gate:secrets` (phase `static`) scans every file git would commit from the judged tree
    (`git ls-files -co --exclude-standard`; tracked files even when ignored), evidence transcripts
    included, for GitHub (including the `ghs_<app id>_<JWT>` installation tokens GitHub issues
    since 2026-04, also as the Actions `GITHUB_TOKEN`), AWS, Slack and npm tokens and private-key
    headers. Bytes are read as latin1, so a NUL or invalid UTF-8 next to a token cannot hide it,
    and text with NUL bytes is scanned again without them (UTF-16); symlinks are skipped. A file
    name that is not valid UTF-8, a listed file it cannot read, and an empty file list are red. A
    finding shows file, line, family and the family's prefix (`ghp_…`), never the secret. There is
    no allowlist: tests and proofs build secret-shaped strings at run time. It scans the tree, not
    history: a secret committed and removed in an earlier commit is not found and must be revoked.
  - `gate:actions-pinned` (phase `static`) requires every `uses:` line in
    `.github/workflows/*.yml|yaml` and in committed `action.yml|yaml` files to name
    `<owner>/<repo>[/<path>]@<40-hex commit sha>` with the tag in a trailing `# <tag>` comment;
    local `./` actions and `docker://…@sha256:` digests pass. It reads lines, not YAML, so it
    accepts a positive grammar and reports every other line: outside block scalars (`run: |`,
    read as text) a line is blank, a comment, a column-0 document marker, a bare `-`,
    `<plain key>: <value>` or `- <value>` (after any `- ` prefixes), and a value is a block scalar
    header, a single-quoted scalar, a double-quoted scalar without backslash escapes, a one-line
    flow sequence of words or quoted scalars, or a plain scalar that starts with no YAML indicator
    and holds no `: ` or ` #`. A line indented under a scalar value (which YAML folds into that
    value) and a block scalar line indented less than the scalar's first line are findings too.
    Separators are ASCII spaces; before a comment (` #`) only printable ASCII is allowed; NUL,
    U+FFFD, a lone CR, U+0085, U+2028, U+2029 and a BOM after the start are refused anywhere,
    since YAML parsers disagree on them. Each finding names the construct and how to rewrite it.
  - Both, and `gate:repo-files` (no `CLAUDE.md`, no paths that differ only by case, no tracked
    `node_modules`), are this repository's scripts for good (#248). Since #394 their rows of
    `.aletha/gate.json` run the judge's script on its own,
    `node "$ALETHA_GATE_JUDGE/tools/gate/checks/<id>.mjs" --root "$ALETHA_GATE_ROOT"`, instead of
    Stage 0's runner, so CI's job `gate` judges a PR with the default branch's script, never the
    PR's copy. Each prints its findings and exits 1, or exits 0 printing nothing (a skip: its
    reason), through `tools/gate/checks/tool.mjs`; a check that throws is red with its error. None
    of them needs `node_modules` in the judge or the judged tree, so the job runs `repo-files`
    before it installs `pr/`. File names and contents are data: names come from
    `git ls-files -z`, nothing of the tree runs; `secrets` skips symlinks, `actions-pinned` reads a
    workflow that is a symlink through the link, as Stage 0 did.
  - Job `workflow-lint` runs zizmor (version and wheel hash pinned in the workflow; Python with
    `-I`, so no file of the PR checkout is importable) on the PR head's `.github/` with `--offline`
    (no token, no API lookups) and `--no-config` (a PR could add a config file). Exceptions are
    inline `# zizmor: ignore[<rule>]` comments with a reason, in the protected workflow files; the
    one today allows `pull_request_target` in `protected-paths.yml`. Offline, its online audits
    (`impostor-commit`, `ref-confusion`, `known-vulnerable-actions`) do not run.
  - Job `audit` (`.github/workflows/audit.yml`, #357) runs `pnpm audit --audit-level high` on the
    lockfile (no install, no token). An advisory that does not apply is ignored in the protected
    `pnpm-workspace.yaml` (`auditConfig.ignoreGhsas`, with its reason in a comment; none today),
    never on the command line, so a local `pnpm audit --audit-level high` gives the same verdict.
    The root lockfile only: each reference fixture's lockfile has its own advisory
    `audit (<name>)` job in `fixtures.yml`, outside `main-red` (see [Reference fixtures](reference-fixtures.md)). It runs
    on a pull request that changes `pnpm-lock.yaml`, `package.json`, a `packages/*/package.json`,
    `pnpm-workspace.yaml`, `.npmrc` or `audit.yml` (a `paths` filter, hence its own workflow file:
    `gate.yml` must run for every PR), once a day on `main` (`cron: "7 5 * * *"`; the advisory
    database changes without a push) and by hand (`gh workflow run audit --ref main`). Before #357
    it ran in every `gate.yml` run, 137 billed minutes on 2026-11-23 for a lockfile no PR of that
    day changed. It fails closed and tells a finding from no report, as the fixture audits do: red
    with pnpm's severity counts after its `Severity:` line, red and "no finding" when pnpm exits
    non-zero without one (registry or audit endpoint unreachable), red on exit 0 without a summary
    line. A red run on `main` (the daily one, or one dispatched on `main`) files a `main-red` issue
    through the workflow's own `main-red` job, so a new advisory is worked before anything else
    without anyone opening the Actions tab. An issue rather than a failed run's notification:
    GitHub notifies of a failed scheduled run only the user who created the workflow or last
    changed its cron line
    ([notifications for workflow runs](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs)),
    here an agent's bot commit, not the owner.
  - Both jobs assert their tool's result line (fail closed). A red `workflow-lint` in a run
    dispatched on `main` and a red `audit` of `main` open a `main-red` issue.
  - **Required checks.** The ruleset on `main` requires `gate`, `gate-exec` and `workflow-lint`,
    each bound to the GitHub Actions app (`integration_id` 15368). `workflow-lint`'s verdict is a
    function of the PR's protected `.github/` files and the pinned zizmor alone, so it costs only
    PyPI availability and stops a human from merging a red workflow change. `audit` stays
    advisory: its verdict changes with the advisory database rather than the PR, a registry
    outage would block every merge, and a path-filtered workflow never reports on most PRs, which
    a required check must ("If a workflow is skipped due to path filtering … checks associated
    with that workflow will remain in a 'Pending' state",
    [workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)).
    Every change that can alter its verdict (`pnpm-lock.yaml`, `package.json`,
    `pnpm-workspace.yaml`, `.npmrc`) is protected and waits for a human merge, who sees a red
    `audit`; an advisory published later turns the next daily `audit` of `main` red. The three
    required jobs run on every pull request, since a job skipped by its `if:` reports "Success"
    and does not block a merge even as a required check
    ([Using conditions to control job execution](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-jobs-with-conditions)).
    The one exception is an edit of the title or body alone (#96; `ship` makes one per run): it
    changes nothing a job judges, so every job is skipped, in a concurrency group of its own that
    cancels no run. The skipped checks carry another name than the required ones
    (`gate (not re-run: text edit)`, or the raw expression where GitHub does not evaluate it), so
    the verdict of the head's own run stays the newest under `gate`, `gate-exec` and
    `workflow-lint`. An edit that changes the base branch runs everything.
    `tools/ci/workflows.test.mjs` holds that, and the per-event table below. Any change to the
    required checks also changes `.github/ruleset-main.json` (see [Ruleset drift](ruleset.md)).
    The check runs `aletha/guardrails`, `aletha/evidence` and `aletha/feature-map`, which the job
    `publish` creates on this repository's pull requests since #470, are published but not
    required ([Check runs](check-runs.md), "This repo").
  - **Which event runs which job (#357).** The test evaluates every `if:` and `needs:` of the
    workflows as GitHub does (`tools/ci/workflow-sim.mjs`, `workflow-expr.mjs`,
    `workflow-yaml.mjs`; no YAML dependency, the `actions-pinned` grammar keeps the files simple):

    | `gate.yml` run          | `gate` | `gate-exec` | `evidence-link`              | `publish`                    | `workflow-lint` | `main-red`             |
    | ----------------------- | ------ | ----------- | ---------------------------- | ---------------------------- | --------------- | ---------------------- |
    | pull request            | runs   | runs        | runs (this repository's PRs) | runs (this repository's PRs) | runs            | never                  |
    | PR title or body edited | never  | never       | never                        | never                        | never           | never                  |
    | push to `main`          | runs   | skipped     | skipped                      | skipped                      | skipped         | when `gate` fails      |
    | dispatch on `main`      | runs   | runs        | skipped                      | skipped                      | runs            | when any of them fails |
    | dispatch on another ref | runs   | runs        | skipped                      | skipped                      | runs            | never                  |

    A push to `main` runs only the static `gate`: the ruleset requires a branch that is up to date
    with `main` and merges by squash, so the merge commit's tree is the PR head's, which
    `gate-exec` and `workflow-lint` tested minutes before. `gate` stays, judged by the pushed
    commit's own `tools/`, to notice a `main` that is red for a reason outside any PR (a judge
    that changed on the default branch); `main-red` needs all three jobs, and a skipped one is no
    failure (`failure()` is true when "any ancestor job fails",
    [expressions](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions)).
    **What that gives up:** a flaky or runner-dependent failure of the tests or proofs on `main`
    after a merge is no longer seen there, only in the next PR's run; and a merge through the
    admin bypass (not up to date, or with failed checks) is not tested on `main` at all. After
    such a merge the owner runs the full set on `main` by hand: `gh workflow run gate --ref main`
    (`workflow_dispatch`; a red run opens a `main-red` issue). A dispatched run has no pull
    request: `gate` judges the ref with its own `tools/` and skips the coverage step;
    `gate-exec` checks out the branch by name (`github.ref`), so `rerun --check` re-runs the proofs
    of a ticket branch and re-runs nothing on any other. Pushes and dispatched runs are
    separate concurrency groups (`gate-<event>-<ref>-run`), so a merge does not cancel the owner's run.
    **`evidence-link` (#241)** comments the evidence page `gate-exec` uploaded
    ([Evidence page in CI](evidence.md)). It needs `gate-exec`, runs unless the run was cancelled
    (so a head whose `gate-exec` failed also updates the comment), only on `pull_request` from
    this repository (`head.repo.full_name == github.repository`: a fork PR gets no comment; a
    dispatch has no pull request, so its `if:` reads none), and is not a required check: a failed
    comment blocks no merge, and `main-red` does not need it. It is the only job of a
    pull-request run with a write permission (`pull-requests: write`, beside `contents: read`;
    `main-red`'s `issues: write` runs on `main` only) and runs no PR code: like `gate`, it checks
    out the default branch's tip, sparse (`/tools/ci/` and `/.nvmrc`), into `base/`, and never
    the PR head. What it gets is data: `page-url` comes out of `gate-exec`, which ran PR code, so
    `tools/ci/evidence-comment.mjs` (Node builtins only) refuses any URL other than
    `https://github.com/<repo>/actions/runs/<this run id>/artifacts/<digits>` and any head SHA (from
    the event payload) other than 40 hex digits, and builds the comment from the run id, the
    artifact id and the head SHA only; values reach `run:` only through `env`, and nothing from
    the page or the artifact is read or executed. `pull_request` and not `workflow_run` or
    `pull_request_target`: the job reads the upload's output directly, in the same run, with no
    artifact lookup. What it does not stop: on `pull_request` the job's definition comes from the
    PR's merge commit, so a same-repository PR that edits `gate.yml` runs its own version with this
    token before anyone merges it. Whoever can push such a branch already has write access here
    (and could add any workflow); a fork PR's token is read-only and the job is skipped for it.
    While `evidence-comment.mjs` is not on the default branch (the runs of #241's own PR) the job
    prints a notice and exits 0. `tools/ci/workflows.test.mjs` holds its row of the table and
    fails on a copy that comments on forks, on a dispatch, or not after a failed `gate-exec`.
    Measured on 2026-11-23 (138 `gate.yml` runs, each job's duration rounded up to whole minutes
    as GitHub bills it): a successful push run took 8.3 billed minutes on average (`gate-exec`
    4.8, `gate` 1.5, `audit` 1, `workflow-lint` 1) and now takes `gate`'s 1.5; a pull-request run
    10.0, now 9.0 without `audit`. At that day's volume (96 pull-request runs, 84 of them
    successful and 95 with an `audit` job, and 42 pushes) that is 382 of the workflow's 1,254
    billed minutes a day (push runs: `gate-exec` 203, `audit` 42, `workflow-lint` 42; PR runs:
    `audit` 95), less about 5 for the daily audits. **Dependency cache.** `gate-exec`'s
    `setup-node` cache (`cache: pnpm`, keyed by the lockfile's hash and restored by that exact key
    only) was saved on `main` by every push run, where every PR could restore it; now no run on
    `main` saves it after a lockfile change (a dispatched one does), so each PR's first `gate-exec`
    run installs without it and saves its own entry of about 39 MB. That costs no billed minute:
    on 2026-11-23 the install took 4 s without a cache (`gate`'s `Install pr/`) and 3 to 4 s plus
    4 s of restoring with it (`gate-exec`), so no job refreshes it.
