# GitHub snapshot

`aletha metrics fetch [--repo <owner/name>] --since <YYYY-MM-DD> [--out <file>] [--api-url <url>]`
(core: `packages/core/src/github-snapshot.ts`, the schema, and `github-snapshot-api.ts`, the
mapping of API responses, both pure; HTTP: the client in `packages/cli/src/github/`, the only
product code that talks to the network). Flake rate, lead time and CI minutes need data git does
not have: a squash merge leaves no branch commits on `main`, and CI runs exist only in the
GitHub API. This command copies that data into one file; every computation reads the file, so
the numbers stay reproducible offline and in proofs. The open pull requests are a second snapshot,
[`aletha cockpit fetch`](cockpit-pages.md#snapshot-of-the-open-pull-requests).

- **Token**: `GITHUB_TOKEN`, else `GH_TOKEN`, from the environment, with read access to pull
  requests, Actions and contents (in a workflow:
  `permissions: { contents: read, pull-requests: read, actions: read }`). The CLI never creates
  or looks one up, never runs `gh`, never prints or writes it, and sends it only in the
  `Authorization` header to the origin of `--api-url` (default `https://api.github.com`): fetch
  follows no redirect itself; the command follows one on the same origin (at most 3 in a row) and
  refuses one, or a `Link` next page, on another origin. `--api-url` must be https, or plain http
  on `127.0.0.1`, `localhost` or `[::1]` (a local stub); anything else is refused before the
  token is read.
- **Calls**, one at a time: GraphQL `pullRequests(states: MERGED)` by update time, newest first,
  100 per page, until a page's last PR was updated before `--since` (a merge updates a PR);
  `GET /repos/{o}/{r}/actions/runs?created=>=<since>T00:00:00Z&per_page=100` paged by the `Link`
  header, and when GitHub counts more than 1000 (its cap per query) one listing per UTC day from
  the fetch's own day back to `--since` (a single day above 1000 is refused, naming it);
  `GET …/actions/runs/{id}/attempts/{k}` for every earlier attempt of a re-run; three calls for the
  checks the default branch requires (#648): `GET /repos/{o}/{r}` for its name,
  `GET …/rules/branches/{branch}?per_page=100` (the rules of every active ruleset that applies,
  organisation ones too, paged by `Link`) and `GET …/branches/{branch}` (classic protection); then
  `GET …/actions/runs/{id}/jobs?filter=all&per_page=100` (paged by `Link`) for every finished run
  (every attempt has a conclusion) without jobs yet, newest run first: one call per run, the bulk
  of a fetch. This repository on 2026-11-23, since 2026-11-17: 82 merged PRs and 398 runs, two
  re-run: 1 + 4 + 2 = 7 calls before the jobs, 398 jobs calls, 405 in all (three more since #648). A first fetch over 30
  days at about 70 runs a day (2100 runs, so one listing per day): about 5 GraphQL pages + 32
  listings + some 10 to 20 attempts + 2100 jobs calls, about 2150, more than the 1000 requests an
  hour the Actions `GITHUB_TOKEN` gets per repository (5000 for a user token): it takes three
  runs of the command an hour apart. A daily fetch into the same file then needs 5 + 32 + about
  70 jobs calls (computed from these counts, not measured).
  Known limit: a merged PR on a later page that is updated while the pages are read (a comment,
  its branch deleted) moves to the first page and is missed by that fetch; the next fetch has it.
  A single page (up to 100 PRs updated since `--since`) cannot miss one.
- **Reuse**: when `--out` already holds a valid snapshot of the same repository (names compared
  case-insensitively), a run finished there with jobs that the listing names at the same latest
  attempt, finished, is taken from there with its attempts and jobs, without a call: a finished
  run's jobs never change. Fetched again: a new run, a run unfinished there (its jobs still
  change), a run without jobs there (an older snapshot, or a rate limit), a run re-run since (a
  later attempt). A file at `--out` that is not JSON, breaks the schema or is of another
  repository is not reused and is replaced; the output says `reused <n> runs` and why.
- **Errors** exit 1 with `metrics fetch: <METHOD> <path>: <status> <message>` (on 401 and 403
  also the access needed), name the call and key path of a response without the expected fields,
  and leave an existing snapshot as it was. A **rate limit** (429; 403 with no requests left or a
  `retry-after`; GraphQL `RATE_LIMITED`) on the PR list, a runs listing or an attempt stops the
  command at once, without retry, naming the reset time. When the PR list and whole UTC days of
  runs were complete (per-day mode only), it writes them with `since` set to the oldest complete
  day and says to run again after the reset for the full range; otherwise it writes nothing. A
  single listing proves no day complete before it ends: GitHub does not document the order of the
  run list. A rate limit on a **jobs** call stops only the jobs calls, never retried: the snapshot
  is written with every run, those not reached without `jobs`, the command prints
  `rate limit reached: <n> runs without jobs; fetch again after <reset, UTC>` and exits 0; the
  next fetch into the same file reuses what it got and continues. A job listing that is not final
  (a job without a start or end, a job of an attempt the listing did not name) adds no jobs to
  that run at all; a job listed again with the same name, start and end (one a "re-run failed
  jobs" attempt took over) is kept once, at its first attempt. A rate limit on a call for the
  required checks stops there alike: the snapshot is written without `requiredChecks`, no jobs call
  follows, a line says `required checks not read; fetch again for them`, exit 0. A 5xx or no
  answer there after the retries leaves the key out with the same line, and the jobs calls go on.
  A 403 or 404 on
  one of them is no error: GitHub hides a protection the token may not read, so the source is
  recorded as `unread`. Any other error of a jobs call (a
  404 for a run deleted after it was listed, a 401, a 403 that is no rate limit) exits 1 and
  writes nothing, like every other call, so the calls made so far are spent for nothing.
  With `--allow-rate-limit` (#1210) a stop at GitHub's rate limit, in a listing or in the later calls,
  also prints one `::warning::` line and exits 0. What is written stays the same, except that a stop
  does not replace a snapshot at `--out` that reaches further back and was fetched less than two days
  before: it writes nothing and says so. The rendered
  [daily run](metrics-daily-run.md#the-run-of-another-repository) passes it.
- **Server errors and no answer** (#576): the client of `metrics fetch` retries a GET or GraphQL
  query that gets a 5xx or no answer (a connection that fails, or no answer within 20 s per try,
  twice the 10 s after which GitHub ends a request itself) twice, after 1 s and then 2 s, and at
  most 10 times per fetch; after that such a call fails at its first try (its message then has
  no ` after <n> tries`). A 2xx or 5xx body the 20 s cut short counts as no answer and uses up
  one retry without being sent again; a cut 401, 403 or 404 fails as before. Nothing
  else is retried: not a rate limit (it stops the command, see above), not 401, 403 or 404, not a
  REST POST. The wait is injected (`FetchContext.wait`; tests pass one that returns at once, the
  CLI blocks its thread as the ticket tools' polls do). A jobs call that still fails is skipped:
  the run stays in the snapshot without `jobs` and the fetch goes on; a jobs call that started
  with the 10 retries already spent and fails also ends the jobs calls, the runs not reached keep
  no jobs. The
  fetch prints, after `<n> API calls`, one line per skipped call
  (`metrics fetch: GET …/runs/<id>/jobs?filter=all&per_page=100: 502 Server Error after 3 tries; the run is kept without jobs`)
  and last `<k> jobs calls failed: <n> runs without jobs; fetch again for their jobs` (before a
  rate-limit or budget line, when the jobs calls also stopped there), and exits 0; the next fetch
  into the same file asks again for their jobs. Any other call that still fails (the PR list, a
  runs listing, an attempt) exits 1 and writes nothing, as before. The bound for the daily run
  (`timeout-minutes: 15`; the failed runs of 2026-12-01 took under two minutes): when GitHub
  answers a 5xx at once, as it did then, at most 15 s of waits and 10 extra requests per fetch;
  when every failing try hangs, at most 21 tries end at their 20 s deadline (10 retries or cut
  bodies, at most 10 first tries that were retried, and the one after which the fetch stops or
  fails), about
  7 minutes plus the 15 s of waits. The retries count against `--max-calls` like any request; a
  retry the budget does not cover is not sent, nor waited for, and the fetch stops there as at
  the budget (`--max-calls <n> reached before <call>; not sent`, though that call's earlier try
  was sent and failed). `correct fetch` and `gate publish` pass no wait: their calls are never
  retried.
- **Call budget** (#560): `--max-calls <n>` (a whole number from 1 on, checked before anything
  else) caps the requests of one fetch, so a cold start leaves room in the token's hourly REST
  limit for the other workflows. The client counts every request, a followed redirect too, and
  throws `CallBudgetSpent`, a `RateLimited` without a reset time, instead of sending one beyond
  `n`; the fetch handles it as the rate limit (same exit codes, same partial writes), its lines
  naming `--max-calls <n>` instead of a reset. A stop before the jobs advises a higher budget,
  since the same one would repeat the same calls (written runs without jobs are not reused); a
  stop in the jobs calls advises fetching again, which reuses the runs that got their jobs. The
  snapshot needs no new field: schema 1
  already marks an incomplete fetch by runs without `jobs` and by a later `since`, and the readers
  name what that leaves unmeasured. The daily run does not pass it yet
  ([Daily metrics run](metrics-daily-run.md)).
- **Snapshot**, schema 1, validated on read by `parseGithubSnapshot` (strict: an unknown key, a
  missing one and a wrong value are named by key path):

      { schema: 1, repo: "<owner>/<name>", since: "YYYY-MM-DD", fetchedAt: "<UTC instant>",
        requiredChecks?: { branch, checks: [{ context, integrationId, source }], unread: [] },
        pulls: [{ number, headRefName, headSha, createdAt, mergedAt, mergeCommit, firstCommitAt,
                  review?: { mergedBy, approvals: [{ state, submittedAt, kind,
                                                      mayWrite?, onMergedHead? }] } }],
        runs: [{ id, workflow, event, headSha, headBranch, createdAt,
                 attempts: [{ attempt, conclusion, startedAt,
                              jobs?: [{ name, startedAt, completedAt }] }] }] }

  `pulls` holds every PR merged from `since` 00:00Z to `fetchedAt`, sorted by `number`;
  `headSha` is the PR's head commit at merge, `mergeCommit` the commit on the base branch (null
  if GitHub has none), `firstCommitAt` the author date of the PR's first commit (null without
  one). `runs` holds every workflow run created in that range, sorted by `id`; `workflow` is the
  workflow file's path, `headBranch` null for a run without a branch; `attempts` are 1 to n in
  order, `conclusion` null while one runs. `jobs` is optional, so the schema stays 1 and a
  snapshot written before jobs were fetched still parses; a run has it on every attempt or on
  none (`runs.<i>.attempts: must have jobs on every attempt or on none`), and only when every
  attempt has finished; a job's `startedAt` and `completedAt` are timestamps (a wrong one is
  named by its path, `runs.0.attempts.0.jobs.0.completedAt`). Schema 2 was not needed: no key
  changed meaning, and an old reader of schema 1 would refuse the new key rather than misread it.
  `requiredChecks` is optional for the same reason and says what the default branch `branch`
  required when the snapshot was fetched. `source` is `ruleset` or `branch protection`;
  `integrationId` is the GitHub App that must report the check, null when any may; a ruleset that
  requires a workflow counts as the check of the workflow's path. `unread` names each source GitHub
  did not let the token read: `checks` empty means "none required" only when `unread` is empty too,
  and the key's absence means the fetch did not get that far or is older. `branch` is null when the
  repository itself could not be read. Rules that ask for something else than a check
  (`code_scanning`, `required_deployments`) are not listed.
  `review` (#1211) is optional for the same reason; a fetch writes it for every pull request.
  `mergedBy` says who merged by kind: `human`, `pr-author`, `bot` or `unknown` (a deleted account).
  `approvals` holds the approvals (`state` `APPROVED`) by anyone but a bot, by time, the first 100 of
  a pull request; `kind` is `evidence` when the first line of the review is
  `<!-- aletha:evidence-review -->` (`EVIDENCE_REVIEW_MARKER` in `github-snapshot-api.ts`), else
  `diff`. The [trust quota](metrics.md#trust-quota) reads both. `mayWrite` (GitHub's
  `authorCanPushToRepository`) says whether the reviewer can push to the repository, as of the
  fetch; `onMergedHead` whether the approval was given on the head that was merged and not on an
  older one (#1259). Both are absent from a snapshot written before they were fetched.
  [`cockpit sample`](cockpit-pages.md) reads them; the [trust quota](metrics.md#trust-quota) says why
  it does not.
  Keys are written in this order with two-space indent, jobs by start, then end, then name, so two
  fetches of the same data differ only in `fetchedAt`; the file is written to a temp file and
  renamed. GitHub clears a run's `pull_requests` once the branch is deleted, so readers match runs
  to PRs by `headBranch`/`headSha` and the PR's `headRefName`/`headSha` and time range, never by
  that field.

- **Personal data**: no login, name, e-mail address or review text is stored. The logins of a pull
  request's author, merger and approvers and the text of approvals are requested, to tell the kinds
  above apart, and dropped when the answer is read; of the branch and
  its rules only the checks' names, sources and app ids are kept. The file does
  hold branch names, commit SHAs and when commits and runs happened, so by default it is written
  to `.aletha/.cache/metrics/github.json` at the repository root, which git ignores; share or
  commit it only on purpose.
