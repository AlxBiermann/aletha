---
covers:
  - "packages/core/src/github-snapshot*"
  - "packages/cli/src/metrics/fetch*"
  - "packages/cli/src/metrics/github-api.ts"
  - "packages/cli/src/metrics/index.ts"
  - "packages/cli/src/metrics/git.ts"
  - "fixtures/metrics/api/**"
last_verified: 2026-11-23
status: verified
---

# metrics fetch

## Sub-features

- `trellis metrics fetch [--repo <owner/name>] --since <YYYY-MM-DD> [--out <file>] [--api-url <url>]`
  is the only metrics command that goes online. It writes one snapshot file of the merged PRs and
  the Actions workflow runs of a GitHub repository from `--since` (00:00 UTC) on; every
  computation reads that file, offline. `--repo` defaults to the `origin` remote's GitHub
  repository, `--out` to `.trellis/.cache/metrics/github.json` at the repository root (git
  ignores `.trellis/.cache/`), `--api-url` to `https://api.github.com`.
- The token comes from `GITHUB_TOKEN`, else `GH_TOKEN`, in the environment, and goes only into
  the `Authorization` header of requests to the origin of `--api-url`. The command never runs
  `gh`, never creates a token, never prints or writes one (an API message that echoes it is
  printed with `***`).
- Calls, one at a time, with Node's built-in `fetch` and `redirect: "manual"`: GraphQL
  `pullRequests(states: MERGED, orderBy: UPDATED_AT DESC, first: 100)` paged until a page's last
  PR was updated before `--since`; `GET /repos/{o}/{r}/actions/runs?created=>=<since>T00:00:00Z&per_page=100`
  paged by the `Link` header; above 1000 runs (GitHub's cap per query) one listing per UTC day,
  newest first; `GET …/runs/{id}/attempts/{k}` for every earlier attempt of a re-run. GitHub
  Enterprise Server: `--api-url https://<host>/api/v3` puts GraphQL at `/api/graphql`.
- Snapshot schema 1 (`parseGithubSnapshot` in `packages/core/src/github-snapshot.ts`): `repo`,
  `since`, `fetchedAt`, `pulls` (`number`, `headRefName`, `headSha`, `createdAt`, `mergedAt`,
  `mergeCommit`, `firstCommitAt`) and `runs` (`id`, `workflow` (the file path), `event`,
  `headSha`, `headBranch`, `createdAt`, `attempts` 1 to n with `conclusion` and `startedAt`).
  Sorted, keys in that order: two fetches of the same data differ only in `fetchedAt`. Written to
  a temp file and renamed.
- Output: `fetched <p> merged PRs and <r> workflow runs (<a> attempts) of <repo> since <date>: <file>`
  and `<n> API calls`.
- Refusals, exit 1, before any request: an impossible or future `--since`, a `--repo` that is not
  `<owner>/<name>` (or none and no GitHub `origin`), an `--api-url` that is not https or plain
  http on `127.0.0.1`, `localhost` or `[::1]` (`refusing to send a token over plain http …`), no
  token (naming both variables and the read access needed), no `--out` outside a git
  repository. During the fetch: an HTTP error (`metrics fetch: <METHOD> <path>: <status> <message>`,
  plus the needed access on 401 and 403), a response without the expected fields (naming call and
  key path), a redirect or a next page on another host, a host that does not answer, a single day
  above 1000 runs. None of them touches an existing snapshot.
- A rate limit (429; 403 with no requests left or `retry-after`; GraphQL `RATE_LIMITED`) stops at
  once, without retry, naming the call, the calls made and the reset time. When whole UTC days
  were complete (only in the per-day mode), it writes them as a snapshot with a later `since` and
  says so; otherwise nothing is written.

## How to get to it (user POV)

With a token that can read the repository's pull requests, Actions and contents:
`GITHUB_TOKEN=… trellis metrics fetch --since 2026-11-17` in a clone prints the counts and writes
`.trellis/.cache/metrics/github.json`. In a workflow, give the job
`permissions: { contents: read, pull-requests: read, actions: read }` and pass
`GITHUB_TOKEN: ${{ github.token }}` in its `env`. During development the command is
`node packages/cli/src/bin.ts metrics fetch …`. The file is then read offline by
`trellis metrics summary --github .trellis/.cache/metrics/github.json` (windows that start on or
after `--since`; a shorter `--window` for a recent one) and `trellis metrics changes --github …`
(flake rate: `metrics-summary.md`, `metrics-changes.md`).

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs metrics-fetch`. It starts a `node:http`
stub on `127.0.0.1` on a port the OS picks (printed as `<stub>`) that serves
`fixtures/metrics/api/`: two GraphQL pages (the second ends before `--since`, so the third is
never asked for, and holds a PR merged before it), one runs page with a run on its second
attempt and a push run, and the first attempt of the re-run. The CLI runs with a dummy token in
its environment. It asserts the exact output (`4 API calls`), the four requests in order with the
token on each and the GraphQL cursors, the snapshot against
`fixtures/metrics/api/expected-snapshot.json` but for `fetchedAt`, no token and no login
(`octocat` is in the fixture's `actor`) in output or file; then that a 401, a runs response
without `workflow_runs` and a redirect to another host each exit 1 with their exact message and
leave the snapshot byte-identical; finally the defaults in a temp repo with a GitHub `origin`
and that this repository git-ignores the default path.

## Gotchas

- Proofs never see a token and have no network: the driver uses the local stub, the unit tests
  (`packages/cli/src/metrics/fetch.test.ts`) a stub `fetch`. They cover the per-day split with
  `Link` pages, a day above 1000 runs, a same-host redirect (followed and counted), a next page on
  another host, the rate limits and the partial write, `GH_TOKEN` and GitHub Enterprise Server.
- GitHub clears a run's `pull_requests` once the PR's branch is deleted, so runs are matched to
  PRs by `headBranch`/`headSha` against `headRefName`/`headSha`, never by `pull_requests`.
- The snapshot holds no logins, names or e-mail addresses; it does hold branch names, SHAs and
  when commits and runs happened, which is why it lives under the git-ignored `.trellis/.cache/`.
- `--since` is a UTC day; the newest day of the per-day mode is the fetch's own UTC day.
- PRs are paged by update time: one on a later page that is updated during the fetch jumps to
  the first page and is missed by that fetch (the next one has it). Blank token variables count
  as unset; `--repo` refuses a name of dots only (`acme/..` would change the API path).
