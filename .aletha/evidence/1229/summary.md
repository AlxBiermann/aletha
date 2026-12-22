## Summary

You asked for the data and pages of the cockpit, so that a pull request can be judged on its evidence without its diff. A new command group, `aletha cockpit`, fetches the open pull requests, says which ones wait for a person and why, writes the review pages, draws merged changes for a second look, and writes the level and its numbers as a page. Nothing here opens a port, signs in or approves: that is #1237, and `docs/architecture/cockpit-pages.md` says what it can build on.

## Changes

- `aletha cockpit fetch` writes `.aletha/.cache/cockpit/open.json`: metadata, checks, review states and the evidence record of every open pull request; no diff, source, body, comment or login.
- `aletha cockpit queue` prints the pull requests that wait for a person, why, and whether the evidence is enough or what is missing.
- The evidence is compared with the head in your clone; for a head the clone lacks, the command prints the `git fetch` that brings it and never calls the evidence enough.
- `aletha cockpit review --out <folder>` writes the queue and one evidence view per pull request: what is missing first, then criteria, proofs, media, the independent review and the changed paths. The diff is only a link.
- `aletha cockpit sample` draws merged changes nobody approved, by chance and the same for everyone on one day; `sample record` keeps the outcome in `.aletha/samples.jsonl`.
- `aletha cockpit page --out <file>` writes the overview: the levels in the words of `aletha level` and seven numbers over 30 days.
- All pages work without script and ask the network for nothing; what a pull request wrote is shown as text.
- The video on the page of `aletha evidence page` now has a name for screen readers.

## After merge

none

## Risks and deviations

- "Never automatic" paths are the policy's protected paths until #1216 brings its fixed list; one function, `neverAutomaticFiles`, takes it.
- The queue is stricter than the ticket: a head the clone cannot compare, a missing or edited `criteria.json`, an independent review that asks for changes or read another change, and an expected check that did not run rule out a judgement on evidence alone.
- Expected checks are the three `aletha/*` groups and what the base branch requires. A repository whose gate config has no row in a group cannot judge on evidence until its gate config has a check in every group; the page names the group and the rows to add.
- An approval by an account without write access takes a merged change out of the sample, because the metrics snapshot does not tell them apart (#1259).
- "Blocks the main line" means a branch of GitHub's Revert button, or a branch other open pull requests are based on. A repair of a red `main` under another name is not recognised.
- The goal on the evidence view is the author's summary, marked as such; the ticket is a link, since its text is not fetched.
- `aletha cockpit page` reads the whole history like `aletha level`; on this repository it took about a minute on a busy machine.
- The public site (`docs/site/cli.html`) does not list the new commands yet: it is a protected path and would hold this pull request for you (#1258).

## Untested until merge

- `aletha cockpit fetch` ran only against a local copy of GitHub's answers, since agents get no token for it; the reviewer ran its GraphQL queries read-only against this repository and the answers were accepted.
