# Security checks and required checks

- **Security checks: gate check or CI job.** A check belongs in the gate when it can hold in every
  session: offline, deterministic, dependency-free, fast (the stop hook and pre-push run the whole
  gate locally, possibly offline, within the PRD's 2-minute budget). It then runs in the required
  job `gate` too and needs no check context of its own. A check that needs the network or non-Node
  tooling is a job of `.github/workflows/gate.yml` instead.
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
  - Job `workflow-lint` runs zizmor (version and wheel hash pinned in the workflow; Python with
    `-I`, so no file of the PR checkout is importable) on the PR head's `.github/` with `--offline`
    (no token, no API lookups) and `--no-config` (a PR could add a config file). Exceptions are
    inline `# zizmor: ignore[<rule>]` comments with a reason, in the protected workflow files; the
    one today allows `pull_request_target` in `protected-paths.yml`. Offline, its online audits
    (`impostor-commit`, `ref-confusion`, `known-vulnerable-actions`) do not run.
  - Job `audit` runs `pnpm audit --audit-level high` on the PR head's lockfile (no install, no
    token). An advisory that does not apply is ignored in the protected `pnpm-workspace.yaml`
    (`auditConfig.ignoreGhsas`, with its reason in a comment; none today), never on the command
    line, so a local `pnpm audit --audit-level high` gives the same verdict. The root lockfile
    only: each reference fixture's lockfile has its own advisory `audit (<name>)` job in
    `fixtures.yml`, outside `main-red` (see [Reference fixtures](reference-fixtures.md)).
  - Both jobs assert their tool's result line (fail closed) and feed `main-red`.
  - **Required checks.** The ruleset on `main` requires `gate`, `gate-exec` and `workflow-lint`,
    each bound to the GitHub Actions app (`integration_id` 15368). `workflow-lint`'s verdict is a
    function of the PR's protected `.github/` files and the pinned zizmor alone, so it costs only
    PyPI availability and stops a human from merging a red workflow change. `audit` stays
    advisory: its verdict changes with the advisory database rather than the PR, and a registry
    outage would block every merge. Every change that can alter it (`pnpm-lock.yaml`,
    `package.json`, `pnpm-workspace.yaml`, `.npmrc`) is protected and waits for a human merge, who
    sees a red `audit`; an advisory published later turns the next `main` run red. Any change to
    the required checks also changes `.github/ruleset-main.json` (see [Ruleset drift](ruleset.md)).
    From 2026-11-23 until 2026-12-01 Actions runs none of them and the owner merges every PR
    through the admin bypass after a local stand-in for them (override in `overrides` of
    `.trellis/policy.json`; [This repo vs. the product](this-repo.md), [Actions out of minutes](actions-out-of-minutes.md)).
