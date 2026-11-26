## Summary

The ticket asked for the last step of the workflow a repository installs for H-2: a command that turns the gate's results file into the check runs `aletha/guardrails`, `aletha/evidence` and `aletha/feature-map` on a pull request's head commit. There is now `aletha gate publish --results FILE --sha COMMIT`, a REST `post` in the CLI's GitHub client, and a driver that takes the two command lines out of the printed workflow and runs them as two jobs against a local stub. The command treats the results file as hostile input, because the job that read the pull request wrote it. Nothing in this repository's own workflows changes, and nothing here called GitHub.

## Changes

- `aletha gate publish` creates one finished check run per group, in the fixed order, on the commit of `--sha`; it prints `published aletha/GROUP: CONCLUSION` for each and exits 0 when all three were created, whatever their conclusions.
- The token is read from `GITHUB_TOKEN` (else `GH_TOKEN`) in the environment only, is never printed, and is sent only to the API host of `--api-url` or `GITHUB_API_URL`; the repository is `--repo` or `GITHUB_REPOSITORY`. The results file cannot choose the host, the repository, the commit or a check run's name.
- Refused before any request, each with its own line: a symbolic link, a directory or a FIFO at the path; a file over 1 MiB (before it is parsed); a file that is not JSON or that `parseGateResult` does not accept (a fourth group, a missing one, another name, a conclusion its checks do not imply); a list of more than 2000 entries; a file that judged another commit than `--sha`, or none.
- Of the file, only the check ids, their statuses and the report lines of red checks reach GitHub. The report lines stay inside a code fence they cannot close, without control characters and cut in length; the title is one line of at most 200 characters; the summary never exceeds 65535 bytes.
- A request GitHub refuses, or that gets no answer, does not stop the other two. The command then exits 1, names the needed permission once (after a 401 or 403) and ends with `gate publish: not published:` and the names. Only a rate limit ends the requests.
- `GithubApi.post` in `packages/cli/src/github/client.ts`: one REST POST, never redirected, never retried. Three changes there reach `metrics fetch` and `correct fetch` too: an answer that ends while it is read is now a refusal naming the call instead of a crash; a rate limit is decided by status and headers before the body is read; and the token is blanked in an API message before the message is cut to 200 characters.
- New feature map and driver `gate-publish`; `docs/architecture/check-runs.md` has a new section "Publishing" (the API call, the permission, the commit binding, the refusals and what they do not prevent, fork pull requests, a second run on the same commit).
- The feature maps `gate-codeowners`, `gate-protected-paths` and `metrics-fetch` each got a note, because they cover `packages/cli/src/gate/index.ts` and `packages/cli/src/github/`; all three features were driven again.

## After merge

none

## Risks and deviations

- Deviation from the ticket's earlier text, decided by the orchestrator before `start`: after a refused request the other groups are still sent and the command exits 1 naming what was not published (the ticket said: stop at the first refusal). Reason: a check run that is missing leaves a required check pending, so one refusal should not withhold the other verdicts. The ticket and the wording of P1 and P5 were edited before `start`; no criterion changed after it.
- A forged results file that is consistent and names the right head commit is still published as it is: three green verdicts for a red tree, or a report of the forger's wording inside the fence. The refusals bound what such a file can do (three check runs of fixed names on one commit), not whether its verdicts are true. That rests on what the judging job executes (`docs/architecture/gate-workflow.md`, "Still exposed").
- Started with `--allow-overlap` against #458 (PR #483), granted by the orchestrator: both set the line `last_verified` of the feature map `metrics-fetch` to the same date. #483 merged first, so that line is no change of this branch any more; the map's change here is one new bullet under Gotchas about the client.
- Scope edited before `start`: the three feature maps above were added; the lines for `gate-workflow.ts`, `gate-result.ts` and their tests were dropped, because the printed steps run as #466 wrote them and `parseGateResult` already refuses another group list.
- The summary limit is counted in UTF-8 bytes, not in characters as the ticket says. Bytes are never fewer than characters, so the summary fits either way; a report in a script of three bytes per character is cut earlier than GitHub may require.
- The conclusion in a request is computed again from the statuses of the group's checks instead of copied from the file. For every file `parseGateResult` accepts the two are equal.
- A skipped check's `reason` is not sent (it is free text); the summary says `skipped`.
- Only the last component of the results path is refused as a symbolic link; the directories above it are the workflow's own.
- Not in the ticket, from the review: the 2000-entry bound on the file's lists (a consistent 1 MiB file with 75,000 ids kept the reviewer's run busy for 42 seconds before its requests went out, because `parseGateResult` compares ids pairwise), and the three changes to existing client code named under Changes, in a file the ticket's Scope marks as shared for the `post` method only.

## Untested until merge

- Nothing ran against GitHub. Read from GitHub's documentation only: that `permissions: checks: write` is enough to create a check run, that the answer to a created check run carries a numeric `id` (the command counts an answer without it as not published), what a fork's read-only token is answered with, that the summary limit is 65535 characters, how the summary renders, and that the pull request shows and a required check takes the latest of two check runs of one name.
- The printed workflow has never run on GitHub Actions. The driver runs the two `run:` lines the way Actions runs a step, but not the checkout, upload or download actions; the first real run is #470.
- The tests and the driver ran on macOS only, once with `CI=true` and without `GH_TOKEN` and `GITHUB_TOKEN`. No Linux runner has run them: the refusal of a symbolic link (`O_NOFOLLOW`), the FIFO test (it calls `mkfifo`) and the driver's `bash` steps are the parts that depend on the platform.
