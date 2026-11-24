# GitHub review signals

`trellis correct fetch [--repo <owner/name>] --since <YYYY-MM-DD> [--out <file>] [--api-url <url>]`
(#295; core: `packages/core/src/correction-github.ts`, the schema, and `correction-github-api.ts`,
the queries and the mapping of API responses, both pure; HTTP: the client in
`packages/cli/src/github/`) copies pull requests with their reviews and review threads into its
own snapshot, by default `.trellis/.cache/corrections/github.json` at the repository root, which
git ignores. It is not part of the metrics snapshot: it holds pull requests in every state, is
refreshed when the loop runs rather than daily, and its schema changes with L-1 and the model
variant (#230) without touching K-2's contract. `collect --github` (#298) reads it offline.

- **Boundary**: the one of `metrics fetch` ([GitHub snapshot](metrics-github-snapshot.md)): the token from
  `GITHUB_TOKEN`, else `GH_TOKEN`, only to the origin of `--api-url`, same-origin redirects only,
  never retried on a rate limit, printed as `***` when an error echoes it. Access: pull requests
  and contents, read (`permissions: { contents: read, pull-requests: read }`).
- **Calls**: GraphQL only. `pullRequests` in every state by update time, newest first, 50 a page
  with each pull request's first 100 reviews and review threads (a thread by its first comment),
  until a page's last pull request was updated before `--since`; a kept pull request with more
  gets its further pages of 100 by its own cursor (`pullRequest(number:)`). This repository on
  2026-11-23, since 2026-11-17: 2 calls. No body, title or other text is requested.
- **Snapshot**, schema 1, validated on read by `parseCorrectionSnapshot` (strict, key paths):

      { schema: 1, repo, since, fetchedAt,
        pulls: [{ number, url, headRefName, state: "open"|"closed"|"merged", createdAt, closedAt, mergedAt,
                  reviews: [{ url, state, submittedAt, author }],
                  threads: [{ url, createdAt, path, line, author }] }] }

  `pulls` holds every pull request updated from `since` 00:00Z to `fetchedAt`, sorted by number,
  each with all its submitted reviews (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`;
  a pending one is left out) and review threads (one started in a pending review is left out),
  sorted by time, then URL. `author` is a kind,
  never a login: `unknown` (a deleted account), `bot` (`__typename` `Bot`, or a login ending in
  `[bot]`), `pr-author` (the pull request's author), else `human`. Logins are read only to decide
  the kind. An agent pull request is one whose `headRefName` starts with the policy's
  `branchPrefix`; the snapshot does not decide that.

- **Rate limit**: the command stops at once and exits 1. After whole pages every pull request
  updated after the day of the last one read is complete, so those days are written with that
  later `since` (replacing an existing snapshot, as metrics fetch does) and the message names the
  range still missing; otherwise nothing is written. Every write goes to a temp file first, then
  is renamed, so a reader never sees a half-written file.

## Collecting the snapshot

`trellis correct collect --since <date> --github <snapshot>` (#298; core:
`snapshotCorrections` in `packages/core/src/correction-github.ts`; CLI:
`packages/cli/src/correct/github.ts`) reads the snapshot and the policy before git history:
a missing, non-JSON or invalid snapshot (each key path named), one of another repository than
the `origin` remote (case-insensitive; without a GitHub `origin` it is taken and its line says
`not compared`), a `--since` before the snapshot's `since` (it holds nothing older) and a
missing or invalid `.trellis/policy.json` each exit 1 and write nothing. Agent pull requests are
those whose `headRefName` starts with `branchPrefix`; others (a human's own work, `smoke/` probes)
give nothing. Per agent pull request, in number order, each signal dated on or after `--since`
by the UTC date of its own instant becomes one `unclassified` entry:

| Signal                                                | `source`                                             | note                                                         |
| ----------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| review with state `CHANGES_REQUESTED`, author `human` | the review URL (`…/pull/<n>#pullrequestreview-<id>`) | `changes requested: on agent PR #<n>`                        |
| review thread whose first comment's author is `human` | that comment's URL (`…/pull/<n>#discussion_r<id>`)   | `review comment: on agent PR #<n> at <path>[:<line>]`        |
| pull request with state `closed` (without a merge)    | the pull request URL                                 | `closed agent PR: #<n> (<headRefName>) closed without merge` |

Authors `bot`, `pr-author` and `unknown`, other review states (approvals, plain comments,
dismissed requests), conversation comments, replies and merged or open pull requests themselves
give nothing; whether a thread is resolved or outdated is not in the snapshot, so every human
thread start counts. The links do not change when a thread gains replies or the snapshot is
fetched again, so idempotence stays the exact `source`. The GitHub entries follow the git ones
and the queue is written once, through a temp file renamed over it. Output starts with
`github snapshot: <repo> from <since>, fetched <fetchedAt>`, and the summary line adds
`<c> closed agent PR, <q> changes requested, <m> review comment`; without `--github` the output
is as before.
