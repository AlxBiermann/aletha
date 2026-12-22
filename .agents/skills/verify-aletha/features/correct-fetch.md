---
covers:
  - "packages/core/src/correction-github*"
  - "packages/cli/src/correct/fetch*"
  - "packages/cli/src/correct/screen-access.ts"
  - "packages/cli/src/correct/index.ts"
  - "packages/cli/src/github/snapshot-fetch*"
  - "fixtures/corrections/api/**"
last_verified: 2026-12-22
status: verified
---

# correct fetch

## Sub-features

- `aletha correct fetch [--repo <owner/name>] --since <YYYY-MM-DD> [--out <file>] [--api-url <url>]`
  is the only `correct` command that calls GitHub. It writes one snapshot file of the pull requests
  of a GitHub repository updated from `--since` (00:00 UTC) on, in every state, with their
  reviews and the starts of their review threads; `correct collect --github` (#298) reads that
  file offline. `--repo` defaults to the `origin` remote's GitHub repository, `--out` to
  `.aletha/.cache/corrections/github.json` at the repository root (git ignores
  `.aletha/.cache/`), `--api-url` to `https://api.github.com`. It is not the metrics snapshot:
  other pull requests, refreshed when the correction loop runs, its own schema.
- GitHub traffic and decision traffic are two boundaries. `fetch` sends a GitHub token to the
  GitHub API and nothing to a decision model, whatever `decisionModel` the policy names;
  `correct suggest` (#1105, map `correct-suggest.md`) asks the decision model through the
  `decide` entry and never reads a GitHub token or calls GitHub. The help of `fetch` names both
  halves: the only `correct` command that calls GitHub, and `correct suggest` and
  `correct transcript` (map `correct-transcript.md`) as the ones that ask the decision model.
- The network boundary is the one of `metrics fetch`, through the client in
  `packages/cli/src/github/`: the token comes from `GITHUB_TOKEN`, else `GH_TOKEN`, and goes only
  into the `Authorization` header of requests to the origin of `--api-url`; never `gh`, never
  created, printed (an API message that echoes it is printed with `***`) or written. Same-origin
  redirects of a GET only; a POST is never redirected and a redirect to another host is refused
  before anything is sent there. The option checks and their order, the `--repo` and `--out`
  defaults and the write through a temp file are the steps it shares with `metrics fetch` in
  `packages/cli/src/github/snapshot-fetch.ts` (#110).
- Calls, one at a time, all GraphQL `POST /graphql`: `pullRequests` ordered by update time,
  newest first, 50 a page, each with its number, URL, head branch, state, creation, close, merge
  and update times and its author's login, its first 100 reviews (URL, state, submission time,
  author) and its first 100 review threads (the first comment's URL, time, path, line, state and
  author), paged until a page's
  last pull request was updated before `--since`; a kept pull request with more reviews or
  threads gets each further page of 100 by its own cursor (`pullRequest(number:)`). No body,
  title or other text is requested. This repository since 2026-11-17: 2 calls.
- Snapshot schema 1 (`parseCorrectionSnapshot` in `packages/core/src/correction-github.ts`):
  `repo`, `since`, `fetchedAt`, `pulls` (`number`, `url`, `headRefName`, `state` `open`,
  `closed` (without a merge) or `merged`, `createdAt`, `closedAt`, `mergedAt`, `reviews`: `url`,
  `state` (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`), `submittedAt`, `author`;
  `threads`: `url`, `createdAt`, `path`, `line` (null: none), `author`). `author` is a kind,
  never a login: `unknown` (a deleted account), `bot` (`__typename` `Bot`, or a login ending in
  `[bot]`), `pr-author` (the pull request's author), else `human`. A pending review, a thread
  started in a pending review and a thread without a comment are left out. Strict: an unknown key
  (a `login`, a `body`), a missing one, a
  state that contradicts `closedAt`/`mergedAt` and an unsorted list are named by key path. Pulls
  by number, reviews and threads by time, then URL, keys in that order, two-space indent: two
  fetches of the same data differ only in `fetchedAt`. Written to a temp file and renamed.
- Output: `fetched <p> pull requests (<r> reviews, <t> review threads) of <repo> since <date>: <file>`
  and `<n> API calls`.
- `--with-review-context --out <new file>` (#1135, `packages/cli/src/correct/fetch-context.ts`)
  is the explicit private capture: the same paging and rate limits with the opt-in queries of
  #1130, which also ask each thread's first comment for `body` and `diffHunk`, written as the
  schema-2 envelope (`docs/architecture/correction-github.md`, "Private review-context
  capture"). Without the flag nothing changes: the same three queries byte for byte, the same
  file and output, even with a `decisionModel` and a hosted key in the environment.
  - Opt-in, before any request (`screen-access.ts`): no proof run, gate or CI marker; a work
    tree with its own policy (else local task mode); a valid policy committed on
    `refs/remotes/origin/main` that protects itself, is not `tracker.adapter: "local"` and names
    a `decisionModel`; the same `decisionModel` on `refs/heads/main` and in a valid work-tree
    policy; `origin` and `--repo` naming the policy's `board.repo`, `--api-url`
    `https://api.github.com` (or a loopback stub); access by `decisionAccess` of the `decide`
    entry, which sends nothing and, for `local`, reads no hosted key. Refusal:
    `correct fetch: --with-review-context refused: <reason>; nothing requested` and `fix: …`.
  - Destination, before any request: `--out` required, no `..` segment, under
    `.aletha/.cache/corrections/`, not `github.json`, no link or file on the way, untracked,
    git-ignored, nothing there yet: `correct fetch: --out <file> <why>; nothing requested`.
  - Published owner-only (`0600`) through an exclusive temp file hard-linked into place, never
    over anything, after checking again that its folder is the one checked before the fetch; a
    failed write names the error code and leaves no temp file; `github.json` stays as it was.
    Output: `fetched … with <k> review contexts of <repo> since <date>: <file>`, a line that the
    file is private and how to remove it (also after a partial write at a rate limit),
    `<n> API calls`.
  - GitHub's message of a failed request is withheld (it may quote the text): one fixed line,
    the access needed on 401 and 403, and a `fix:` pointing to a plain fetch. A rate limit
    writes the complete days and their contexts and asks for a new `--out`.
- Refusals, exit 1, before any request: an impossible or future `--since`, a `--repo` that is not
  `<owner>/<name>` (or none and no GitHub `origin`), an `--api-url` that is not https or plain
  http on `127.0.0.1`, `localhost` or `[::1]` (`refusing to send a token over plain http …`), no
  token (naming both variables and the read access needed), no `--out` outside a git
  repository. During the fetch: an HTTP error (`correct fetch: <METHOD> <path>: <status> <message>`,
  plus the needed access on 401 and 403), a response without the expected fields (naming call and
  key path), a GraphQL error, a host that does not answer. None of them touches an existing
  snapshot.
- A rate limit (429; 403 with no requests left or `retry-after`; GraphQL `RATE_LIMITED`) stops
  at once, without retry, naming the call, the calls made and the reset time, and exits 1. After
  whole pages (with their further review and thread pages) every pull request updated after the
  day of the last one read is complete: those days are written with that later `since`, and the
  second line names the range still missing; otherwise nothing is written.

## How to get to it (user POV)

With a token that can read the repository's pull requests and contents:
`GITHUB_TOKEN=… aletha correct fetch --since 2026-11-01` in a clone prints the counts and writes
`.aletha/.cache/corrections/github.json`. In a workflow, give the job
`permissions: { contents: read, pull-requests: read }` and pass `GITHUB_TOKEN: ${{ github.token }}`
in its `env`. During development the command is `node packages/cli/src/bin.ts correct fetch …`.
Agents in this repository get no token for product commands, so the owner or a workflow runs it.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs correct-fetch`. It starts a `node:http`
stub on `127.0.0.1` on a port the OS picks (printed as `<stub>`) that serves
`fixtures/corrections/api/`: page 1 with #8 (open, `agent/8-…`: a human `CHANGES_REQUESTED`
review, a bot approval, threads by a human, a bot and the pull request's author, a second thread
page), #9 (merged, `smoke/…`) and #7 (closed without merge, `agent/7-…`); the second thread page
of #8 (one more human thread); page 2 with #3, updated before `--since`, whose further thread
page is never asked for. The CLI runs with a dummy token in its environment. It asserts the exact
output (`3 API calls`), the GraphQL variables of the three requests, that no query asks for a body
or a title, the token on every request, the snapshot against
`fixtures/corrections/api/expected-snapshot.json` but for `fetchedAt`, and no token and none of
the fixture's logins in output or file; that a 401 exits 1 with its message and the access needed
and leaves the snapshot byte-identical; finally the defaults in a temp repo with a GitHub
`origin` and that this repository git-ignores the default path.

Then the capture, from `fixtures/corrections/api/context-pages.json` (synthetic replies only), in
a temp repo that opts in on `refs/remotes/origin/main` with a `local` decision model whose
loopback URL is a second stub, and in an isolated child environment (PATH, a fresh HOME and
state folder, the dummy token; no CI, gate or proof marker, no hosted key): the exact output, the
three requests (page 1, the second thread page of #12, page 2) each asking the first comment for
exactly `body diffHunk` and no other text, a `0600` file holding exactly the fixture's
`expected-contexts` and no excluded text, token or login, `github.json` untouched and no temp
file. `collect --github` of the capture prints and queues exactly what its schema-1 snapshot
gives, without text. The same capture with `CI=1` is refused before any request, and a GitHub
error that quotes review text is withheld and leaves no file. The decision-model stub is never
asked.

## Gotchas

- The author kinds and the rule that tells them apart are in `packages/core/src/github-actor.ts`,
  which `metrics fetch` uses for approvals and mergers too (#1211).
- Proofs never see a token and have no network: the driver uses the local stub, the unit tests
  (`packages/core/src/correction-github.test.ts`, `packages/cli/src/correct/fetch.test.ts`) a
  stub `fetch`. They cover the author kinds, a second page of reviews, a redirect to another
  host, the rate limits with and without a complete day, `GH_TOKEN`, an echoed token and GitHub
  Enterprise Server. `packages/cli/src/github/snapshot-fetch.test.ts` covers the shared steps:
  the order of the option checks, the defaults from git, a git that cannot start (refused as
  `correct fetch: cannot run git: …` since #110) and a write that cannot finish.
- GraphQL gives a bot's login without `[bot]` and `__typename` `Bot`; REST adds the suffix. Both
  count as `bot`. An app that opened the pull request and comments on it is `bot`, not
  `pr-author`: neither is a human signal.
- Logins are requested to tell the kinds apart and dropped in the mapping; the file holds links,
  branch names, file paths and times, which is why it lives under the git-ignored
  `.aletha/.cache/`.
- Pages run by update time: a pull request on a later page that is updated while the pages are
  read jumps to the first page and is missed by that fetch; the next one has it. `since` filters
  by the pull request's last update, so a kept pull request carries all its reviews and threads,
  also older ones.
- `packages/cli/src/correct/index.ts` registers every `correct` subcommand, so a change to
  another one's options or help text (as #293's `collect` description, #299's `propose`, the
  `--timeout`, `--transcripts` and `--no-run` options #301 gave `propose`, #388's `check`, or
  #1105's `suggest`, which also moved `fetch`'s registration into a function of its own and
  reworded its description) drifts this map too: drive `correct-fetch` again and note it here; the snapshot never holds
  review records, which `collect` reads from `.aletha/evidence/<N>/review.json` in git history.
  #1138 updated `suggest` help to mention private usage staging. The `correct-fetch` drive ran
  again unchanged: even a capture with a configured model makes no decision request.
- `packages/core/src/correction-github.ts` also holds what `collect --github` (#298) makes of a
  snapshot (`snapshotCorrections`, `GITHUB_SIGNAL_PREFIXES`; map `correct.md`): a change there
  drifts this map without changing the snapshot; drive `correct-fetch` again. #298 added both and
  the `--github` option of `collect`; `fetch` and its schema stayed as they were.
- The unit tests of the capture (`packages/cli/src/correct/fetch-context.test.ts`) run in
  scratch repositories with an injected `fetch` and a trapped global `fetch` (no System One
  call): `-t "capture consent"` (every refusal of the opt-in, the unchanged default fetch, no
  hosted-key read for `local`), `-t "private context pages"` (two pages, collect as metadata,
  rate limits) and `-t "refuse unsafe context output"` (each unsafe destination, a failed
  write, a folder swapped for a link during the fetch, withheld GitHub messages, malformed
  envelopes in `collect`). A capture's `--api-url` must be `https://api.github.com`, the API of
  the github.com `origin`, or a loopback stub; a plain fetch keeps any `--api-url`.
- #1130 added the screening snapshot (schema 2, `correction-github-context.ts`): opt-in queries
  `CORRECTION_CONTEXT_PULLS_QUERY` and `CORRECTION_CONTEXT_THREADS_QUERY` that add the first
  comment's `body` and `diffHunk`, and a strict envelope around the unchanged schema-1 snapshot
  (`docs/architecture/correction-github.md`). It is a data contract only: `fetch` still sends
  the three metadata queries byte for byte, its snapshot holds no text and no login, and
  `parseCorrectionSnapshot` refuses a `body`, a `diffHunk`, a `login` and `schema: 2`. Its unit
  tests (`packages/core/src/correction-github-context.test.ts`) run on synthetic in-memory pages;
  the `correct-fetch` drive ran again unchanged.
- #1149 split `screen-access.ts`: `trustedRepository` holds the checks up to the `origin` remote
  and shares them with the private session input of L-4, which opts in with a local provider
  only and words its fixes with `prepare`. The capture keeps its order, texts, `--repo`,
  `--api-url` and `decisionAccess` steps; `packages/cli/src/correct/index.ts` only re-exports
  `prepareTranscriptInput`. Both now read the work tree's policy only as a regular file with one
  name and at most 1,048,576 bytes in a `.aletha/` folder that is no link, opened without
  following a link (else the existing `is not valid` refusal); run git with
  `core.fsmonitor=false` and refuse a NUL in the folder or `PATH` as no work tree; keep a
  work-tree path that ends in a space; and refuse a protected glob too large to match as
  unprotected. The `fetch-context.test.ts` cases and the `correct-fetch` drive ran again
  unchanged.
- #1196 added the `correct transcript` subcommand and the screening help of `collect` to
  `packages/cli/src/correct/index.ts`, and to `screen-access.ts` the work-tree check without a
  policy (`privateWorkTree`, for the transcript replay) and `screeningPolicy`, the capture's trust
  checks without its GitHub target. The capture's order, texts and requests are unchanged, and the
  `correct-fetch` drive ran again unchanged. `collect --github` now also hands the captured texts
  to screening, which asks nothing until its bands are calibrated (map `correct.md`).
- #1229 moved the check of `--max-calls` from `metrics fetch` to `packages/cli/src/github/snapshot-fetch.ts`,
  so that `cockpit fetch` shares it. `correct fetch` has no such option and is unchanged.
- #1231 moved the owner-only publishing of the capture to `packages/cli/src/correct/private-file.ts`,
  which `correct session` uses too, and registered `correct session` and `correct table`. The
  capture's refusals, order and file are unchanged.
