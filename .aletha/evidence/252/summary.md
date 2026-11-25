## Summary

The ticket asked for the one metrics command that reads from GitHub: `trellis metrics fetch` copies the merged pull requests and the Actions workflow runs of a repository into one snapshot file, so flake rate, lead time and CI minutes can later be computed offline from that file. It needs a token in `GITHUB_TOKEN` or `GH_TOKEN`; it never creates one, never runs `gh`, and sends the token only to the API host. On this repository it takes about 7 API calls (82 merged PRs and 398 runs since 2026-11-17). Nothing reads the snapshot yet; the flake-rate ticket #253 is next.

## Changes

- New command `trellis metrics fetch [--repo <owner/name>] --since <date> [--out <file>] [--api-url <url>]`; it writes `.trellis/.cache/metrics/github.json` (ignored by git) and prints the counts and the number of API calls.
- The snapshot has a version (`schema: 1`), a fixed key order and sorting, so two fetches of the same data differ only in the fetch time; readers check it with `parseGithubSnapshot`, which names the key path of every problem.
- Refused before anything is sent: no token (the message names both variables and the read access needed), plain `http` to any host but `127.0.0.1`, `localhost` or `[::1]`, a malformed `--repo` or `--since`.
- The token goes only to the `--api-url` host: a redirect or a next page that points to another host is refused, and a token that an error message echoes is printed as `***`.
- Above GitHub's cap of 1000 runs per query the command fetches one day at a time; a rate limit stops it at once, without retrying, says when the limit resets, and keeps only the days that were complete.
- `docs/architecture.md` (Metrics, "GitHub snapshot") describes the calls, the schema, the rate-limit behaviour and what personal data the file holds.

## After merge

none

## Risks and deviations

- Nothing ran against the real GitHub API in the proofs (they have no token and no network). While writing it, the runs list's fields, `Link` header and rate-limit headers were checked against this repository with read-only calls; the GraphQL query itself has not run against GitHub yet.
- The redirect refusal ends with "the token is only sent to the --api-url host" instead of naming that host, so transcripts never contain the local stub's port.
- The snapshot stores no logins at all (none are requested). It does hold branch names, commit SHAs and when commits and runs happened, which is why it stays in the git-ignored cache folder by default.
- On a rate limit the command writes a snapshot only for whole days that were complete, and only in the per-day mode used above 1000 runs; below that it writes nothing and keeps any older snapshot. Its `since` then shows the later start.
- The pure mapping of API responses sits in its own core file, `packages/core/src/github-snapshot-api.ts`, beside the schema file the ticket names, so neither file grows past the size limit.
- GitHub lists PRs by update time only; a PR on a later page that is updated during the fetch jumps to the first page and is missed by that fetch (the next fetch has it). This repository fits in one page, where it cannot happen.

## Untested until merge

- A real fetch against api.github.com with a token: the proofs use a local stub with recorded responses.
