---
covers:
  - "packages/core/src/task-pr*"
  - "packages/cli/src/task/pr*"
  - "packages/cli/src/task/done.ts"
  - "packages/cli/src/github/client.ts"
last_verified: 2026-12-22
status: verified
---

# task pr

## Sub-features

- Publish the current Done task, or name its number. The recorded branch must be checked out,
  clean and still match every proof. The proof set, transcripts and criteria must match the last
  successful `task done`. A refusal sends no request and pushes nothing.
- Push the task branch with an upstream, without forcing. Look for an open pull request by owner
  and branch. Create a draft if none exists; otherwise replace only its description. `task show`
  includes the URL and the task stays Done.
- The draft uses the playbook and task title. Its description carries the goal, live criteria,
  freeze and explained changes, proof table, transcripts and local verification date. When
  `review.json` exists it must be valid and current; the review follows the evidence and names
  the reviewer, verdict, findings and resolutions.
- Title and description hold none of GitHub's skip instructions: one that a goal, a proof's output
  or a finding quotes is written with a hyphen (`[skip-ci]`), because a squash commit with the
  instruction would start no workflow on the base branch. The driver does not check it; the
  tests of `renderTaskPr` do, form by form.

## How to get to it (user POV)

After `aletha task done`, set `GITHUB_TOKEN` or `GH_TOKEN` with pull request write access and run
`aletha task pr`. A local base requires `--remote team`; supply `--repo acme/reports` when
neither `board.repo` nor the remote URL names the GitHub repository. The command prints
`draft pull request:` or `updated:` and the URL. The API base is `--api-url`, then
`GITHUB_API_URL`, then `https://api.github.com`.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs task-pr` uses
`fixtures/policy/cases/valid/tracker-local-without-board.json`, a temporary local folder,
a bare Git remote and an HTTP server on loopback. Before pushing, it checks the refusals for
an unfinished task, no token and no remote. It compares the pushed tip to HEAD, the draft
fields, proof text, review and URL in `show`. A new commit is refused without a push or API
call; `done` refuses the stale review. After a new review and verification of the revised
criterion, publication pushes the new tip and sends only the new body with PATCH, including
the explanation, refreshed transcript and updated resolution.

## Gotchas

- Proof output and review findings are published. Keep secrets out of both. The summary shows at most
  60 lines per proof. Above 60,000 characters, whole transcripts are omitted from the end;
  an oversized description without transcripts is refused.
- Older tasks without a verification date need another `aletha task done`. This is a work-tree
  verification, not a clean-checkout run. A failed API call can leave a pushed branch; run
  `aletha task pr` again to look up the open pull request before writing.
- The client never retries or follows redirects for the POST that creates a draft or the PATCH
  that updates it. A successful response without JSON reports `the response is not JSON` without
  printing the body.
- A refusal of the shared client also carries GitHub's status since #648; `task pr` prints the same
  lines as before.
- The client has a `put` since #1215; `task pr` still writes with `POST` and `PATCH` only.
