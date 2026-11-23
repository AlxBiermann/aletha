## Summary

The correction loop can now read review signals from GitHub. The new command (for example `trellis correct fetch --since 2026-11-01`) copies the pull requests of a repository, with their reviews and the first comment of each review thread, into its own git-ignored file, `.trellis/.cache/corrections/github.json`. The file holds links, states, times, file paths and a kind of author (human, the pull request's author, bot, deleted account), never comment text and never a login. The next slice (#298) turns that file into queue entries offline; nothing reads it yet.

## Changes

- New command `trellis correct fetch [--repo owner/name] --since YYYY-MM-DD [--out file] [--api-url url]`; it prints how many pull requests, reviews and review threads it wrote and how many API calls it made.
- It talks to GitHub only through the shared client of `metrics fetch` (#290): the token comes from `GITHUB_TOKEN` or `GH_TOKEN`, goes only to the `--api-url` host, and is never printed (an echoed token shows as `***`); without a token, or with plain http to another host, it stops before sending anything.
- Calls: GraphQL only, 50 pull requests a page in every state, newest update first, with up to 100 reviews and 100 review threads each; a pull request with more gets its further pages by its own cursor. A fetch of this repository since 2026-11-17 takes about 2 calls.
- A rate limit stops the command at once without retrying; whole days already complete are written with a later `since`, otherwise nothing is written.
- The snapshot has its own schema (version 1) with a strict parser in `packages/core` that names the key path of every problem; drafts (pending reviews, and threads started in a pending review) and threads without a comment are left out.
- New feature map and driver `correct-fetch` that runs the real command against a local stub; `docs/architecture.md` describes the snapshot under "Correction loop" and lists it under "Repo contracts".

## After merge

none

## Risks and deviations

- No real GitHub call was made: agents here get no token, so the command was driven only against a local stub serving recorded responses (`fixtures/corrections/api/`). The response shapes follow GitHub's GraphQL schema as documented; the claim of 2 calls for this repository comes from the ticket's worked example, not from a run of this command.
- Beyond the ticket text: a review thread whose first comment belongs to a pending review (a draft only the token's owner can see) is left out like a pending review; this needs the comment's `state`, which the query now requests (reviewer finding).
- The shared parts of `metrics fetch` and `correct fetch` (checking `--repo` and `--out`, the atomic write) are two copies for now; moving them into the shared GitHub module touches `metrics fetch` and is follow-up ticket #318.
- Known limit (as in `metrics fetch`): a pull request on a later page that is updated while the pages are read moves to the first page and is missed by that fetch; the next fetch has it.

## Untested until merge

- The command against the real GitHub API (it needs a token the owner or a workflow provides).
