## Summary

The daily `metrics` workflow failed twice on 2026-12-01 because GitHub answered one run's jobs call with `502 Server Error`. Before this change the client never retried anything: a 5xx was printed as `metrics fetch: <call>: 502 Server Error`, a request without an answer as `… no response: <reason>`, and either one ended the whole fetch with exit 1, writing nothing. Now `metrics fetch` sends a call that gets a 5xx or no answer two more times. If a run's jobs call still fails, the fetch keeps that run without jobs, carries on and exits 0. The PR list, a runs listing or an attempt that still fails ends the fetch with exit 1, as before.

## Changes

- The GitHub client retries a GET or GraphQL query that gets a 5xx or no answer, but only when the command passes a `wait`, and only `metrics fetch` does. It tries again after 1 s, then after 2 s (three tries), and makes at most 10 retries per fetch; after that, such a call fails on its first try. Each try of a retried call gets 20 s (twice the 10 s after which GitHub ends a request itself). A 2xx or 5xx body that this deadline cuts short counts as no answer and uses up one retry without being sent again; a cut 401, 403 or 404 fails as before.
- Never retried: a rate limit (it stops the command as before), 401, 403, 404, any REST POST (`gate publish`), and every call of `correct fetch` and `gate publish`, which pass no wait.
- When a run's jobs call still fails after its retries, the run stays in the snapshot without `jobs` and the fetch goes on. A jobs call that started with the 10 retries already spent and then fails also ends the jobs calls, and the runs not reached keep no jobs. After `<n> API calls` the fetch prints one line per skipped call (`metrics fetch: GET …/jobs?filter=all&per_page=100: 502 Server Error after 3 tries; the run is kept without jobs`). Its last line is `<k> jobs calls failed: <n> runs without jobs; fetch again for their jobs`, and it exits 0. The next fetch into the same file asks for those jobs again.
- Every retry counts against `--max-calls`. If the budget does not cover a retry, it is neither sent nor waited for, and the fetch stops there as it does at the budget.
- A call that fails after retries says so in its message (` after 3 tries`).
- Daily run worst case (job `timeout-minutes: 15`; the two failed runs took under 2 minutes): when GitHub answers a 5xx at once, as on 2026-12-01, retries add at most 15 s of waiting and 10 requests. If every failing try hangs, at most 21 tries end at their 20 s deadline: about 7 minutes plus the 15 s of waits.
- The `metrics-fetch` driver now covers both cases. A 502 on every try of run 500's jobs gives three tries, exit 0 and that last line, and `metrics summary` then prints `not measured: CI minutes (1 run without job data …)`. A 403 on the same call is sent once and exits 1.
- Feature maps `metrics-fetch` and `gate-publish` and `docs/architecture/metrics-github-snapshot.md` describe the retries. Both features were driven again.

## After merge

- Run the daily workflow on `main` once: `gh workflow run metrics.yml --ref main`, or in the GitHub UI open Actions → metrics → Run workflow → Branch `main`. Its "Fetch the GitHub snapshot" step should end green.

## Risks and deviations

- The CLI waits between tries with `Atomics.wait`, which blocks the thread. This is how the ticket tools already sleep (`sleep` in `tools/lib/sh.mjs`). The ratchet rule `aletha/no-imperative-timers` rejects `setTimeout`, and an `AbortSignal.timeout` timer is unref'd, so the process could exit in the middle of a wait. Tests inject a wait that returns at once.
- The per-try deadline of 20 s is new. A retried call (a GET or GraphQL query of `metrics fetch`) whose answer, body included, takes longer than 20 s now counts as no answer. Before, Node's own 300 s limits applied.
- The protected wrapper of the daily run (`tools/ci/metrics-fetch.mjs`) only recognises the rate-limit lines. To it, a fetch that kept runs without jobs is a complete fetch: green, with no warning and no job-summary note. Those runs' CI minutes stay empty until a later run fills them in. Changing that would need a protected-path ticket.
- The ticket's Scope lists `features/correct-fetch.md`. That map covers only `packages/cli/src/github/snapshot-fetch*`, which did not change, so it was left alone.
- A body that ends early for any other reason than the deadline (`the response ended early`) still fails the fetch, as before, and is not retried.
- `graphql()` retries any GraphQL call once a wait is given. All of the client's GraphQL calls are queries; a future mutation behind a wait would need to opt out.

## Untested until merge

- A real GitHub 5xx and a real hanging request on the Linux runner. The driver uses a local stub that answers 502 at once, and the unit tests use an injected `fetch`.
- The daily `metrics` workflow on `main` after the merge: whether the 502 was a blip, and whether the snapshot it writes then has runs without jobs.
