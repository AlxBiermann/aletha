---
covers:
  - "packages/core/src/cockpit-snapshot*"
  - "packages/cli/src/cockpit/fetch*"
  - "packages/cli/src/cockpit/index.ts"
  - "fixtures/cockpit/api.ts"
last_verified: 2026-12-22
status: verified
---

# cockpit fetch

## Sub-features

- `aletha cockpit fetch [--repo <owner/name>] [--out <file>] [--api-url <url>] [--max-calls <n>]`
  is the only cockpit command that goes online. It writes the open pull requests of a GitHub
  repository to `.aletha/.cache/cockpit/open.json` (git-ignored); `cockpit queue` and
  `cockpit review` read that file. Keys and rules: `docs/architecture/cockpit-pages.md`.
- Per pull request: number, title (one line, at most 200 characters, no control characters), head,
  base, draft state, age, the author's kind, changed paths, the checks at the head with the counts of
  `aletha/*`, the reviews of people with write access and the commit they are for, unresolved
  threads, auto-merge, the link of CI's evidence page for this very head, the ticket's number with
  its author's kind, and what the evidence record at the head says. Per base branch: the checks GitHub
  requires.
- No body, comment, diff, source file or login is stored. An invalid bundle keeps its first problem.
- It ends with `fetched <n> open pull requests (<m> with evidence) of <repo>: <file>` and
  `<k> API calls`.
- A rate limit, a spent `--max-calls` or a head that moves while it is read: exit 1, nothing
  written, the older snapshot stays.

## How to get to it (user POV)

In a clone whose `origin/<default branch>` has a valid `.aletha/policy.json`, with a token that may read pull requests, issues,
checks, statuses and contents: `GITHUB_TOKEN=… aletha cockpit fetch`. During development the command
is `node packages/cli/src/bin.ts cockpit fetch`.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs cockpit-fetch` starts a stub on 127.0.0.1 that
answers from `fixtures/cockpit/api.ts` and gives the CLI a dummy token. It asserts the output, the
snapshot against `EXPECTED_OPEN`, that no planted text, login or token is in it, that only the two
evidence folders and their `evidence.json` are requested, and that a rate limit leaves the file
byte-identical.

## Gotchas

- GitHub gives no old name for a renamed file here; `renamed` lists such files and the queue asks
  the clone.
- `latestOpinionatedReviews(writersOnly: true)` holds one opinion per person: an approval by someone
  without write access is not in the snapshot at all.
- A pull request can make `.aletha/evidence/<N>` a file or a link; the contents API then answers with
  one object instead of a list, which counts as an invalid bundle and does not end the fetch.
- The button in `aletha cockpit serve` runs this very fetch. Before an approval the server reads the one
  pull request again with the same mapping (`fetch-pull.ts`) and writes no file.
