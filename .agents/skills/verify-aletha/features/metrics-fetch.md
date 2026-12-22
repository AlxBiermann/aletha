---
covers:
  - "packages/core/src/github-snapshot*"
  - "packages/cli/src/metrics/fetch*"
  - "packages/cli/src/github/**"
  - "packages/cli/src/metrics/index.ts"
  - "packages/cli/src/metrics/git.ts"
  - "packages/cli/src/metrics/jobs.ts"
  - "fixtures/metrics/api/**"
last_verified: 2026-12-22
status: verified
---

# metrics fetch

## Sub-features

- `aletha metrics fetch [--repo <owner/name>] --since <YYYY-MM-DD> [--out <file>] [--api-url <url>] [--max-calls <n>] [--allow-rate-limit]`
  is the only metrics command that goes online. It writes one snapshot file of the merged PRs and
  the Actions workflow runs of a GitHub repository from `--since` (00:00 UTC) on; every
  computation reads that file, offline. `--repo` defaults to the `origin` remote's GitHub
  repository, `--out` to `.aletha/.cache/metrics/github.json` at the repository root (git
  ignores `.aletha/.cache/`), `--api-url` to `https://api.github.com`.
- The token comes from `GITHUB_TOKEN`, else `GH_TOKEN`, in the environment, and goes only into
  the `Authorization` header of requests to the origin of `--api-url`. The command never runs
  `gh`, never creates a token, never prints or writes one (an API message that echoes it is
  printed with `***`).
- Calls, one at a time, with Node's built-in `fetch` and `redirect: "manual"`: GraphQL
  `pullRequests(states: MERGED, orderBy: UPDATED_AT DESC, first: 100)` paged until a page's last
  PR was updated before `--since`; `GET /repos/{o}/{r}/actions/runs?created=>=<since>T00:00:00Z&per_page=100`
  paged by the `Link` header; above 1000 runs (GitHub's cap per query) one listing per UTC day,
  newest first; `GET …/runs/{id}/attempts/{k}` for every earlier attempt of a re-run; three calls
  for the checks the default branch requires (#648): `GET /repos/{o}/{r}` (its name),
  `GET …/rules/branches/{branch}?per_page=100` (every active ruleset that applies, paged) and
  `GET …/branches/{branch}` (classic protection); then
  `GET …/runs/{id}/jobs?filter=all&per_page=100` (paged by `Link`) for every finished run (every
  attempt has a conclusion) that has no jobs yet, newest run first. GitHub Enterprise Server:
  `--api-url https://<host>/api/v3` puts GraphQL at `/api/graphql`.
- Reuse: when `--out` already holds a valid snapshot of the same repository (compared
  case-insensitively), a run that was finished there with jobs and that the listing names at the
  same latest attempt, finished, is taken from there with its attempts and jobs: no attempts call,
  no jobs call. Fetched again: a new run, one unfinished there, one without jobs there (an older
  snapshot, or a rate limit), one re-run since. A file at `--out` that is not JSON, breaks the
  schema or is of another repository gives nothing to reuse and is replaced, with a note.
- Snapshot schema 1 (`parseGithubSnapshot` in `packages/core/src/github-snapshot.ts`): `repo`,
  `since`, `fetchedAt`, `pulls` (`number`, `headRefName`, `headSha`, `createdAt`, `mergedAt`,
  `mergeCommit`, `firstCommitAt`, and optional `review`: `mergedBy` and `approvals`) and `runs` (`id`, `workflow` (the file path), `event`,
  `headSha`, `headBranch`, `createdAt`, `attempts` 1 to n with `conclusion`, `startedAt` and the
  optional `jobs`: `name`, `startedAt`, `completedAt`). A run has `jobs` on every attempt or on
  none, and only once every attempt has finished; a snapshot without any `jobs` (written before
  #257) still parses. A job listing that is not final (a job without a start or end, a job of an
  attempt the listing did not name) adds no jobs to that run at all; a job listed again with the
  same name, start and end (one a "re-run failed jobs" attempt took over) is kept once, at its
  first attempt. A jobs call that gets a 5xx or no answer after the retries keeps the run without
  `jobs` (below); any other error of a jobs call exits 1 and writes nothing, as for every call.
  Sorted (jobs by start, then end, then name), keys in that order: two fetches of the same data
  differ only in `fetchedAt`.
  Written to a temp file and renamed.
- Reviews (#1211): each pull request's `review` holds `mergedBy` (`human`, `pr-author`, `bot` or
  `unknown`) and its `approvals` by anyone but a bot (`state`, `submittedAt`, `kind`): `evidence` when
  the first line of the review is `<!-- aletha:evidence-review -->`, else `diff`; `mayWrite` and
  `onMergedHead` (#1259): whether the reviewer can push to the repository, and whether the approval
  is for the merged head. In the fixtures both hold for pull request 12 and neither for 10. Logins and review text
  are read for that and never written. A snapshot without the key still parses. The trust quota of
  `metrics summary --github` reads it.
- Required checks (#648): the optional key `requiredChecks` holds `branch`, `checks` (`context`,
  `integrationId`, `source` `ruleset` or `branch protection`; a required workflow counts as the
  check of its path) and `unread`. A 403 or 404 on one of the three calls does not fail the fetch:
  the source it hid is named in `unread`, so "none required" (`checks` and `unread` empty) differs
  from "GitHub did not say", and a line after `<n> API calls` says
  `required checks: GitHub did not let the token read the ruleset of main`. A rate limit or
  `--max-calls` there stops as in the jobs calls: exit 0, no run has new jobs, the key is absent,
  and `required checks not read; fetch again for them` comes before the last line. A 5xx or no
  answer there after the retries gives the same line, and the jobs calls go on. A snapshot
  written before the key existed still parses. `aletha level --github` reads it (feature `level`).
- Output:
  `fetched <p> merged PRs and <r> workflow runs (<a> attempts, jobs of <j> runs) of <repo> since <date>: <file>`,
  `reused <n> runs` (plus `(<file> <why>)` when the file at `--out` could not be reused) and
  `<n> API calls`.
- Refusals, exit 1, before any request: a `--max-calls` that is not a whole number from 1 on
  (`metrics fetch: --max-calls must be a whole number from 1 on, got "0"`, checked first, so also
  without a token), an impossible or future `--since`, a `--repo` that is not
  `<owner>/<name>` (or none and no GitHub `origin`), an `--api-url` that is not https or plain
  http on `127.0.0.1`, `localhost` or `[::1]` (`refusing to send a token over plain http …`), no
  token (naming both variables and the read access needed), no `--out` outside a git
  repository. During the fetch: an HTTP error (`metrics fetch: <METHOD> <path>: <status> <message>`,
  plus the needed access on 401 and 403), a response without the expected fields (naming call and
  key path), a redirect or a next page on another host, a host that does not answer, a single day
  above 1000 runs. None of them touches an existing snapshot.
- Server errors and no answer (#576): a GET or GraphQL query that gets a 5xx or no answer (a
  failed connection, or none within 20 s per try) is tried again after 1 s, then after 2 s, at
  most 10 retries per fetch (a 2xx or 5xx body the 20 s cut short uses up one, unsent); nothing
  else is retried (no rate limit, no 401, 403 or 404). A call that still fails after retries says
  ` after 3 tries`; once the retries are spent such a call fails at its first try. On a run's jobs
  call the run is kept without `jobs` and the fetch goes on, until a jobs call that started with
  the retries already spent fails, which also ends the jobs calls; after `<n> API calls` it prints
  `metrics fetch: GET …/runs/<id>/jobs?filter=all&per_page=100: 502 Server Error after 3 tries; the run is kept without jobs`
  per such call and last `<k> jobs calls failed: <n> runs without jobs; fetch again for their jobs`
  (followed by the rate-limit or `--max-calls` line when the jobs calls also stopped), exit 0. On
  the PR list, a runs listing or an attempt it exits 1 and writes nothing, as before. Every retry
  counts against `--max-calls`; a retry beyond the budget is not sent and not waited for.
- `graphqlError` also says whether every error of a GraphQL answer has a refusing type: only `factory watch`
  asks, for its one mutation. This command sends queries and reads the message and the rate limit.
- A rate limit (429; 403 with no requests left or `retry-after`; GraphQL `RATE_LIMITED`) on the
  PR list, a runs listing or an attempt stops at once, without retry, naming the call, the calls
  made and the reset time, and exits 1. When whole UTC days were complete (only in the per-day
  mode), it writes them as a snapshot with a later `since` and says so; otherwise nothing is
  written. A rate limit on a jobs call stops only the jobs calls: the snapshot is written with
  every run, those not reached without `jobs`, the last line is
  `rate limit reached: <n> runs without jobs; fetch again after <reset, UTC>`, and the exit code
  is 0. The next fetch into the same file reuses what it got and asks only for the rest.
- `--allow-rate-limit` (#1210): a stop at GitHub's rate limit also prints
  `::warning::metrics fetch stopped at the rate limit: <the command's lines>` on stdout and exits 0,
  whether it wrote nothing, the complete days or runs without jobs. Every other failure, a stop at
  `--max-calls` in a listing included, exits 1 as without it. With the flag a stop in a listing also
  leaves a snapshot at `--out` in place that starts earlier than the complete days and was fetched
  less than two days before, and says `nothing written: only … were complete` and that the file
  `reaches back to 2026-11-01 and stays as it was`. Covered by `packages/cli/src/metrics/fetch-rate-limit.test.ts`.
- `--max-calls <n>` (#288, #560) leaves REST headroom for other users of the token (the Actions
  token allows 1000 requests an hour per repository): the client counts every request, a
  followed redirect too, and does not send one beyond `n`; the fetch then stops as at a rate
  limit (same exit codes, same writes), with the budget named instead of a reset time. In the PR
  list, a runs listing or an attempt: `metrics fetch: --max-calls <n> reached before <METHOD> <path>; not sent`,
  exit 1, and `wrote <file> for <day> to <day> only (…); run it with a higher --max-calls for the range from <since>`
  (complete UTC days, per-day mode) or `nothing written: …; run it with a higher --max-calls`:
  unlike after a rate limit, the same command would make the same calls again (the days written
  hold runs without jobs, which are not reused) and stop at the same request. In the jobs calls:
  `<n> API calls`, then `--max-calls <n> reached: <r> runs without jobs; fetch again for their jobs`,
  exit 0; the next fetch into the same file reuses the runs that got jobs, so the same budget
  goes further each time, as long as it covers the listings and the earlier attempts of the runs
  still without jobs. The snapshot marks the stop as schema 1 marks any incomplete fetch, with no
  field of its own: runs without `jobs`, or a later `since`; `metrics summary` and
  `metrics changes` already name what that leaves unmeasured. The daily `metrics` workflow does
  not pass it yet.

## How to get to it (user POV)

With a token that can read the repository's pull requests, Actions and contents:
`GITHUB_TOKEN=… aletha metrics fetch --since 2026-11-17` in a clone prints the counts and writes
`.aletha/.cache/metrics/github.json`. In a workflow, give the job
`permissions: { contents: read, pull-requests: read, actions: read }` and pass
`GITHUB_TOKEN: ${{ github.token }}` in its `env`. During development the command is
`node packages/cli/src/bin.ts metrics fetch …`. The file is then read offline by
`aletha metrics summary --github .aletha/.cache/metrics/github.json` (windows that start on or
after `--since`; a shorter `--window` for a recent one) and `aletha metrics changes --github …`
(flake rate, lead time, CI minutes: `metrics-summary.md`, `metrics-changes.md`). Run it daily
into the same file: only new runs, and those unfinished or without jobs before, cost a jobs call.
`aletha metrics hotspots` (`metrics-hotspots.md`), the fourth subcommand, reads no snapshot.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs metrics-fetch`. It starts a `node:http`
stub on `127.0.0.1` on a port the OS picks (printed as `<stub>`) that serves
`fixtures/metrics/api/`: two GraphQL pages (the second ends before `--since`, so the third is
never asked for, and holds a PR merged before it), one runs page with a run on its second
attempt and a push run, the first attempt of the re-run, and the jobs of both runs (two
attempts with a parallel `gate` and `lint` job on the second). The CLI runs with a dummy token
in its environment. It asserts the exact output (`reused 0 runs`, `9 API calls`), the nine
requests in order with the token on each (the three for the required checks, then the jobs of run
501, then 500) and the GraphQL
cursors, the snapshot against `fixtures/metrics/api/expected-snapshot.json` but for `fetchedAt`,
no token and no login (`octocat` is in the fixture's `actor`, `octo-…` in the reviews) in output or
file; a second fetch
into the same file (`reused 2 runs`, `6 API calls`: no attempts or jobs call); that a 401, a
runs response without `workflow_runs` and a redirect to another host each exit 1 with their
exact message and leave the snapshot byte-identical; a rate limit on the PR list (exit 1; with
`--allow-rate-limit` the same lines, the warning and exit 0); a 403 that is no rate limit on the rulesets
(exit 0, the `required checks:` line, `unread` naming the ruleset, the checks of classic
protection kept); a 403 rate limit on the jobs of run 500 in
a fresh directory (exit 0, `jobs of 1 runs`,
`rate limit reached: 1 runs without jobs; fetch again after 2026-11-23T13:00:00.000Z`, run 500
without jobs in the file) followed by a fetch that reuses run 501 and asks only for the jobs of
run 500 (`reused 1 runs`, `7 API calls`, the expected snapshot); finally the defaults in a temp
repo with a GitHub `origin` and that this repository git-ignores the default path. Between them,
`--max-calls 8` in a fresh directory (exit 0, the eight requests up to the jobs of run 501,
`8 API calls`, `--max-calls 8 reached: 1 runs without jobs; fetch again for their jobs`, run 500
without jobs in the file), `--max-calls 3` in another (exit 1, three requests, the stop before
`GET …/runs/501/attempts/1` and `nothing written`, no file) and `--max-calls 0` (exit 1, no
request, the refusal); then a 502 on every try of the jobs of run 500 in a temp git repo (exit 0,
`11 API calls`, three tries of that call (the CLI waits 1 s and 2 s between them; the driver checks the requests), the line per skipped
call and `1 jobs calls failed: 1 runs without jobs; fetch again for their jobs` last), followed
by `metrics summary --ref HEAD --until 2026-11-04 --window 3 --github snapshot.json` there
(exit 0, `not measured: CI minutes (1 run without job data started in the window or the day before)`),
and a 403 that is no rate limit on the same call in a fresh directory (exit 1, the call with
`403 Resource not accessible by integration` and the access line, that call sent once, no file).

## Gotchas

- `packages/cli/src/metrics/index.ts` exports the `metrics` command and what `aletha level`
  (`packages/cli/src/level/`) imports: `readSummary`, `MetricsFailure`, the two readers of a
  commit's tree in `git.ts`, `readTreeFiles` and `readTreeTexts`, and their bounds
  `TREE_TEXT_BOUNDS` (shared with `metrics hotspots` since #611); `metrics fetch` uses none of
  them. Another reader is exported there when a module imports it; `gate:dead-code` rejects an
  unread re-export (#114). It also registers the options of the sibling commands, such as
  `metrics summary --schema` (#883, feature `metrics-summary`); `metrics fetch` is unchanged by
  them.
- Proofs never see a token and have no network: the driver uses the local stub, the unit tests
  (`packages/cli/src/metrics/fetch.test.ts`, and `packages/cli/src/github/client.test.ts` for the
  client alone) a stub `fetch`. They cover the per-day split with `Link` pages, a day above 1000
  runs, a same-host redirect (followed and counted), a next page on another host, the rate limits
  and the partial write, `GH_TOKEN` and GitHub Enterprise Server, and `--max-calls`: a stop in
  the jobs calls and the next fetch, before an attempts call, in the per-day listings, at a
  redirect hop, and the refused values (`0`, `-1`, `1.5`, `abc`, empty, `1e3`); and the retries
  (#576) with an injected wait that returns at once: a 502 answered on the retry, a 502 on every
  try of a jobs call and of the runs list, a 503 on the PR list, no answer on a jobs call, 401,
  403 and 404 on a jobs call (one try), the jobs calls ending once the retries are spent, and
  `--max-calls` across retries; the client alone in `packages/cli/src/github/client.test.ts` (the
  waits, the cap of 10 retries, the per-try signal, a body its deadline cut short, no retry of a
  POST, a rate limit or without a wait).
- A failed call names the path and query without the host. A malformed percent escape leaves the
  whole path and query encoded in that message. A non-JSON success says `the response is not JSON`;
  a non-JSON HTTP error uses the status text instead of quoting the body.
- The client (`packages/cli/src/github/client.ts`) is shared with `correct fetch` and, through its
  REST `post`, with `gate publish` (#467; feature map `gate-publish`). `task pr` (#937) uses
  the same client; like REST `post`, `patch` never retries or follows redirects. Since #467 an answer whose
  body ends while it is read is a refusal naming the call
  (`… <status> the response ended early: <reason>`) instead of a crash, a rate limit is decided
  by status and headers before the body is read, and the token is blanked in an API message
  before the message is cut to 200 characters. The steps around it, the option checks in their
  order, the `--repo` and `--out` defaults and the write through a temp file, are shared with
  `correct fetch` in `packages/cli/src/github/snapshot-fetch.ts` (#110).
- The wrapper of the daily run, `tools/ci/metrics-fetch.mjs` (protected), knows only the
  rate-limit lines: a fetch that kept runs without jobs after a 5xx (#576) exits 0 and is a
  complete fetch to it, without a warning or a job-summary note; the next daily run, restoring the
  snapshot from the cache, asks again for those jobs.
- GitHub clears a run's `pull_requests` once the PR's branch is deleted, so runs are matched to
  PRs by `headBranch`/`headSha` against `headRefName`/`headSha`, never by `pull_requests`.
- The snapshot holds no logins, names or e-mail addresses; it does hold branch names, SHAs and
  when commits and runs happened, which is why it lives under the git-ignored `.aletha/.cache/`.
- `--since` is a UTC day; the newest day of the per-day mode is the fetch's own UTC day.
- PRs are paged by update time: one on a later page that is updated during the fetch jumps to
  the first page and is missed by that fetch (the next one has it). Blank token variables count
  as unset; `--repo` refuses a name of dots only (`acme/..` would change the API path).
- Jobs cost one call per run (more above 100 jobs), the bulk of a fetch: this repository starts
  about 70 runs a day, and the Actions `GITHUB_TOKEN` allows 1000 requests per hour per
  repository, so a first fetch over 30 days (about 2100 runs) takes about three runs of the
  command an hour apart; a daily fetch into the same file needs about 70 jobs calls. The unit
  tests cover reuse, the jobs rate limit, a 429, `Link` pages of jobs, an unfinished run (no
  jobs call) and a job still running (no jobs kept).
- The jobs give runner time (`completedAt − startedAt`), not billed minutes: GitHub bills
  private repositories per job rounded up to the whole minute and weighted by the runner's OS,
  and the jobs listing carries no billed figure, so billed minutes are not available from this
  data.
- `packages/cli/src/metrics/git.ts` reads the environment on each git call (with
  `GIT_NO_LAZY_FETCH=1`), so an in-process test that clears inherited `GIT_*` variables steers it;
  its bundle reader takes the bundle folder (`<root><N>/`), since history keeps the evidence root
  of its time (#448), and reads a bundle's usage and rounds files (#636, #864) only when asked;
  `metrics fetch` reads no bundle.
- The client has a `put` since #1215 and a refusal carries GitHub's status; `metrics fetch` writes nothing to GitHub.
- The wait before a retry is `pause` in `packages/cli/src/github/pause.ts` since #1228, shared with `aletha factory`; it blocks as before.
- #1229 moved the check of `--max-calls` to `packages/cli/src/github/snapshot-fetch.ts` (`callBudget`),
  and the reading of a branch's required checks to `required-checks.ts` beside it, both shared with
  `cockpit fetch`. The refusal and the fetch are unchanged.
- `packages/cli/src/metrics/index.ts` also exports `runFetch` for the button in `aletha cockpit serve`, so
  a change there drifts this map too.
- #1231 only added the export `readHotspots` to `packages/cli/src/metrics/index.ts`, for `ratchet packets`.
