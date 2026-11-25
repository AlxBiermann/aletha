---
covers:
  - "packages/core/src/check-run*"
  - "packages/cli/src/gate/publish*"
  - "packages/cli/src/github/client.ts"
  - "fixtures/gate/results/**"
last_verified: 2026-11-25
status: verified
---

# gate publish

## Sub-features

- `aletha gate publish --results <file> --sha <commit> [--repo <owner/name>] [--api-url <url>]` turns the results file of `aletha gate run --results` into three check runs on a commit (H-2): one `POST /repos/{owner}/{repo}/check-runs` per group, in the order `aletha/guardrails`, `aletha/evidence`, `aletha/feature-map`, each `status: completed` with the group's conclusion, a one-line title and a Markdown summary. It prints `published aletha/<group>: <conclusion>` per created check run and exits 0 when all three were created, whatever their conclusions.
- It is the last step of the job `publish` of the workflow `aletha gate workflow` prints, the only step with the token. The results file was written by the job that read the pull request, so it is untrusted input: nothing of it chooses the host, the repository, the commit or a check run's name.
- The commit is `--sha` only (40 lower-case hex digits), never the runner's event file or `GITHUB_SHA`. A results file whose `head` is another commit or `null` is refused: `gate publish: the results judge <head>, not <sha>; nothing was published`.
- The repository is `--repo`, else `GITHUB_REPOSITORY`; the API base is `--api-url`, else `GITHUB_API_URL`, else `https://api.github.com` (https only; plain http on `127.0.0.1`, `localhost` or `[::1]`). The token is `GITHUB_TOKEN`, else `GH_TOKEN`, from the environment: there is no token option, it is never printed (an API message that echoes it shows `***`) and it goes only into the `Authorization` header of requests to the API base's host.
- What is read: the one path `--results` names, and only when a regular file lies there. A symbolic link is not followed, a directory, FIFO, socket or device is not read (`gate publish: results not a regular file: <file> is <what>`), a file over 1 MiB is refused before it is parsed (`gate publish: results too large: <file>: <n> bytes, at most 1048576`), and no more bytes are read than the open file's size.
- What is published: only what `parseGateResult` accepts (`gate publish: results invalid: <file>`, then one indented line per problem: at most 20, each printable ASCII, at most 200 characters; a file that is not JSON gives `(root): not JSON` and none of its bytes). The groups must be the three names in order; a fourth group, a missing one, another order or another name is such a problem. The request's `name` is built from the group list in the code, never copied from the file.
- What of the file reaches GitHub: the ids of a group's checks (cut to 80 characters), their statuses as the fixed words `passed`, `failed`, `skipped`, `not run`, the conclusion computed from those statuses, and the report lines of red checks. The lines are the only free text: they stand inside a code fence, with every backtick replaced by `'` (they cannot close the fence), control and format characters replaced by a space, each cut to 400 characters. The title is one line of at most 200 characters (`2 checks passed`; `1 of 2 checks failed: ratchet`; `2 of 3 checks failed: ratchet (skipped), size (not run)`; `no check in group feature-map`); the summary is cut at a line so it never exceeds 65535 bytes, with the fence closed and a closing note.
- A request GitHub refuses, or that gets no answer, is printed as `gate publish: POST /repos/<owner>/<name>/check-runs: <status> <message>`; the other groups are still sent. The command then exits 1 with, after a 401 or 403, the access line once (`gate publish: the token needs write access to Checks (in a workflow: permissions: { checks: write }); a pull request from a fork gets a read-only token`) and last `gate publish: not published: <names>`. Only a rate limit ends the requests: it is printed with its reset time, and the groups not sent are named as not published. No request is redirected or retried.
- Refused before any request, exit 1, each with one line naming the cause: a `--sha` that is no full commit id, no repository or one that is not `<owner>/<name>`, an API base that is no https URL, no token (naming both variables and the access), and every refusal of the results file above. The checks run in this order: `--sha`, repository, API base, token, results file.
- Running the command again for the same commit creates the three check runs again: it never looks for an existing one. GitHub shows the latest check run of a name.

## How to get to it (user POV)

Print the workflow with `aletha gate workflow --cli "node tools/vendor/aletha.mjs" > .github/workflows/aletha.yml` and commit it on the default branch: its job `publish` runs `aletha gate publish --results "$RUNNER_TEMP/aletha-gate-results/aletha-gate.json" --sha "$HEAD_SHA"` with `GITHUB_TOKEN` in that step's `env`. A user sees the three check runs on the pull request, each with its title and, on a red check, the check's report. By hand: `GITHUB_TOKEN=… aletha gate publish --results gate.json --sha "$(git rev-parse HEAD)" --repo acme/widgets` with a token of a GitHub App that may write Checks. During development the command is `node packages/cli/src/bin.ts gate publish`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs gate-publish`. It needs `bash` and `git`, no token and no network. It prints the workflow with `gate workflow --cli` naming this checkout's Node and source CLI, reads the text as two jobs and asserts that `publish` has no step with `working-directory: pr`, `path: pr` or `../pr`.

For `judge` it builds one small git repository as two checkouts, `base/` on the default branch (a gate config with a green check in `guardrails` and a red one in `evidence`) and `pr/` one commit ahead, takes the gate step's `run:` line and `working-directory` from the text and runs it as Actions runs a step (`bash --noprofile --norc -eo pipefail -c`, the environment `PATH` and `RUNNER_TEMP` only): exit 1 with the red report, and the file the upload step names exists and names the head commit of `pr/`. The hand-over is a copy of that one file into the directory the download step names, in a second `RUNNER_TEMP`.

For `publish` it uses a second directory with a `base/` checkout and no `pr/`, takes the publishing step's `run:` line, `working-directory` and `env` from the text, fills the two expressions with a dummy token and the head commit, adds `GITHUB_REPOSITORY=acme/widgets` and `GITHUB_API_URL` pointing at a `node:http` stub on `127.0.0.1` (a port the OS picks, never printed), and asserts: exit 0 with the three `published` lines; three requests `POST /repos/acme/widgets/check-runs`, each with the dummy token and the head commit, printed as `stub received: aletha/guardrails success, aletha/evidence failure, aletha/feature-map neutral`, and the title and summary of the red one.

Then, with the same step: a stub that answers 403 (three requests, the refusal three times, the access line once, `not published` naming all three, exit 1); and four files at the path, each refused with its exact line and no request: `fixtures/gate/results/red.json` (it judged another commit), `fixtures/gate/results/invalid.json` (its second group's stored conclusion is `success` over a red check), a symbolic link to the real results file, and the real results padded to 1 MiB plus one byte. Temp paths and the head commit are printed as `$RUNNER_TEMP` and `<head>`.

## Gotchas

- A forged results file that is consistent and names the right head commit is published as it is: the refusals bound what a forged file can do (three check runs of fixed names on one commit, text inside a fence), not whether its verdicts are true. What a repository must protect for that is in `docs/architecture/gate-workflow.md`, "Still exposed".
- A red gate is exit 1 in `judge` and exit 0 here: the publishing job is green when it published, also three failures. A required check that is missing stays pending, which is why one refused request does not stop the others.
- The summary limit is counted in UTF-8 bytes, which is never less than characters: a report in a script of three bytes per character is cut at a third of the characters.
- Only the last component of the path is refused as a symbolic link; the directories above it are the workflow's own (`$RUNNER_TEMP/aletha-gate-results`, made by the download step).
- The unit tests cover what the driver does not: `packages/core/src/check-run.test.ts` (titles, the fence, the cut at the limit and one byte above it), `packages/cli/src/gate/publish.test.ts` (a stub `fetch`: one refused request among three, a rate limit, a directory and a FIFO at the path, a file that is not JSON, the forged group lists, a key of the file's choosing in the output, the event file ignored) and `packages/cli/src/github/client.test.ts` (`post`: a redirect refused, the rate limit).
