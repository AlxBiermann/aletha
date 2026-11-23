## Summary

The ticket asked for the last step of showing proof media on a PR: CI uploads the evidence page
that `trellis evidence page` builds, and a comment on the PR links to it. After this change the
required check `gate-exec` builds the page after re-running the proofs and, when a ticket
registered screenshots or videos, uploads it as one unzipped file kept 30 days. A new job,
`evidence-link`, then keeps one comment of `github-actions[bot]` on the PR pointing to that file.
Most PRs have no media: they get no upload and no comment.

## Changes

- New step `Evidence page` in `gate-exec`: passes on a built page, on "no media" and on a PR branch that is not a ticket branch, and fails on anything else, so a medium over 25 MiB or a page over 50 MiB stops the check through the product command's own refusal.
- New step `Upload the evidence page`: uploads that one HTML file unzipped (`actions/upload-artifact` pinned by commit), kept 30 days, only when a page was built; `gate-exec` still has only read access and no command step gets a token.
- New job `evidence-link`: runs only code from `main` (the script `tools/ci/evidence-comment.mjs`), never the PR's code, and is the only job of a pull-request run of `gate.yml` that may write a PR comment (`main-red`, which may write issues, runs only on pushes to `main`). It is not a required check, so a failed comment blocks no merge.
- The script accepts only a link to an artifact of the same run in this repository and builds the comment from the run number, the artifact number and the commit only.
- One comment per PR, found by a hidden marker and its author, updated in place on every push; it is created only when there is a page; a later push without a page edits it to say so. Pull requests from forks get no comment.
- `docs/architecture.md` ("Gate architecture") describes the steps, the job, the permissions, the size limits and what stays exposed.

## After merge

- Open the first pull request whose ticket registered a video, click the link in the comment "Evidence page" and count the clicks until the video plays; note the count (and whether GitHub showed the page or downloaded it) in `docs/architecture.md`, "Gate architecture", bullet "`evidence-link`", in place of "not yet measured".

## Risks and deviations

- Before start I tightened the ticket: a PR from a branch that is not a ticket branch passes the page step without an upload (the page command refuses there, and `gate-exec` would otherwise turn red on such PRs); the upload also needs `include-hidden-files` (the page lies under `.trellis/.cache/`) and `overwrite` (a re-run of the job would fail on the existing name); the commit is read from the event data; and I added P5, a test that runs the two new shell steps from `gate.yml` with stand-in `node` and `gh` commands, so the path with a page is tested before any PR has media.
- `evidence-link` also runs when `gate-exec` failed (only a cancelled run skips it), so an existing comment never keeps pointing at an older commit's page as if it were current.
- A failed upload turns `gate-exec` red, as the ticket's "fail closed" asks; a failed comment turns nothing red.
- Like every job of a pull request from this repository, `evidence-link` runs the PR's own version of `gate.yml`: a PR that edits this job could use its comment permission before anyone merges it. Only someone who can already push to this repository can do that; forks cannot.
- No proof runs the test suite: P6 is `pnpm gate --phase static`, as the ticket says.

## Untested until merge

- This PR has no media, so its own CI run shows only the path without a page: `Evidence page` prints `page: none (no run registered artifacts)`, the upload is skipped, and `evidence-link` prints the notice that its script is not on `main` yet. The path with a page (upload, link, comment created and later updated) is covered by the stub test (P5), not by a real run.
- Whether GitHub opens the unzipped HTML artifact in the browser instead of downloading it, and plays the embedded video inside it, so that the video is two clicks from the PR. If the browser refuses either, a follow-up ticket also uploads the first registered video unzipped as its own artifact.
- Whether `overwrite` replaces the page cleanly when a job is re-run.
