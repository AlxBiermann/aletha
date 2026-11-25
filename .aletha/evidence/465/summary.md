## Summary

H-2 asks for three required checks on a pull request: guardrails, verify evidence and feature-map lint. This is the first slice: a check of a gate config can now say which of the three it counts for (`"group"`), and `aletha gate run --results <file>` writes one JSON file with every check and one verdict per group. Nothing is published to GitHub yet; that is the next slice. Without `--results` and without `group` keys nothing changes for a user: the report and the exit codes are the same.

## Changes

- A check in a gate config may carry `"group"`: `guardrails`, `evidence` or `feature-map`. Another value is refused, and so is a group on a check that runs the judged tree's code (an `exec` check), each with its key path.
- `aletha gate run --results <file>` writes the result as JSON after the checks, also when the gate is red. The report, stderr and the exit code stay as without the flag.
- A group's verdict is `success` only when every one of its checks ran green in this run. It is `failure` when a check is red, was left out by `--only` or `--phase`, or was skipped by `--changed`. It is `neutral` when the config has no check in the group.
- The file records the commit that was judged (`head`) and the config it was judged with (`config`: the path as given and the sha256 of its bytes).
- An existing results file is removed before anything else, also before the flags are read, so a run that is refused (for example for an invalid config or an unknown `--phase`) leaves no file, also not an older one. The gate config itself is refused as the results file. The file is written to a new temporary file and renamed, so a link left at its name is replaced and not written through.
- `parseGateResult` in `@aletha/core` reads the file for the next slice and refuses a file whose stored verdicts do not follow from its own checks.
- New architecture section `docs/architecture/check-runs.md`; the feature map `gate-run` and its driver cover groups and `--results`.

## After merge

none

## Risks and deviations

- Deviation from the ticket as it was groomed, on the orchestrator's instruction, written into the ticket before `start`: a check that `--changed` skipped makes its group `failure` (the groomed text counted a skip as green), the file has a `config` entry, and the write is atomic. For this `packages/cli/src/gate/run-config.ts` was added to the Scope: the config reader now also returns the sha256 of the bytes it parsed.
- `head` is `null` when the judged directory is not the top level of a git work tree, also when it lies inside one. The ticket said `null` only for "no git repository or no commit". Reason: the commit of a repository around the judged directory is not the commit of what was judged. A publishing command must refuse `null`.
- The judged commit is read before the first check and without the caller's `GIT_DIR`, `GIT_WORK_TREE` and similar variables, so a gate started from a git hook or with `--root` names the judged tree's commit. Uncommitted changes in the judged tree are not detected: `head` names the commit also when the tree differs from it. Whoever publishes the file for a commit must judge a clean checkout; `docs/architecture/check-runs.md` says so. Not ticketed.
- When the results file cannot be written after the checks ran (for example a full disk), the run ends with `gate: --results <file>: cannot be written (<code>)` and exit 1, and the text report is not printed. Not ticketed.
- The file is consistent, not signed: whoever can write it can write a consistent one. The run and the publication belong in the same job; `docs/architecture/check-runs.md` says so. Not ticketed.
- Without `--root` the checks run in the directory the file is written to, so a check could write a file of that name during the run; the gate's own file replaces it at the end.
- This repository's own `.aletha/gate.json` has no `group` keys yet (#470, after a promote carries this schema).
- The check id pattern exists twice, in `gate-config.ts` and in `gate-result.ts` (review nit): `gate-config.ts` is shared with #400 and the ticket limits the change there to the `group` key. Not ticketed.

## Untested until merge

- No Linux runner ran the tests or the proofs: `rm`, `rename` and the exclusive create of the temporary file were exercised on macOS only. The tests were run once locally with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN`.
- `gate`, `gate-exec` and `workflow-lint` do not run until 2026-12-01 (Actions minutes).
