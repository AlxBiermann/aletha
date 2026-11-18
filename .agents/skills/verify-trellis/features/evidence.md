---
covers:
  - "packages/core/src/evidence*"
  - "packages/cli/src/evidence/**"
last_verified: 2026-11-18
status: verified
---

# evidence

## Sub-features

- Works on the git repository that contains the working directory, for the issue `N` of the branch
  `agent/<N>-…` (`GITHUB_HEAD_REF` instead, only inside GitHub Actions). The bundle is
  `.trellis/evidence/<N>/evidence.json` with one `P<n>.txt` transcript per run; the format is the
  one `tools/evidence.mjs` writes, plus optional per-run `artifacts` (`screenshot`, `video`,
  `trace` with a relative `path` and an optional `chapter`).
- `evidence run <P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>` runs
  the command with bash at the repo root, stderr interleaved, in the proof environment (no GitHub
  tokens, `NO_COLOR=1`, `FORCE_COLOR=0`, `CI=1`, `TRELLIS_EVIDENCE_RUN=1`), writes the transcript,
  replaces or adds the run, and records `exitCode` and `sourceHash`. Exit 0 exactly when the exit
  code is the expected one and the output regex (if any) matches the ANSI-stripped output.
- `evidence rerun` runs every stored command again and rewrites exit codes, transcripts and source
  hashes; exit 1 when a run no longer passes.
- `evidence rerun --check` writes nothing; exit 1 when a run no longer passes or its `sourceHash`
  differs from the current sources (`stale: <id>` per run).
- `evidence summary` prints the Markdown for a PR body: a table `id | claim | command | result`
  and the first 60 transcript lines per run.
- Refusals, each with exit 1: off an `agent/<N>-…` branch (with the hint
  `node tools/ticket.mjs start <N>`; `rerun --check` exits 0 there instead), outside a git
  repository (git's message, also for `rerun --check`), malformed arguments (with the usage), and
  an invalid bundle (every problem at once: key path, duplicate id, transcript path, stray file in
  the bundle folder, missing transcript).

## How to get to it (user POV)

On a ticket branch, run `trellis evidence run P1 "the claim" -- <command>` for each proof
criterion, `trellis evidence rerun --check` before pushing, and `trellis evidence summary` for the
PR body. During development the command is `node packages/cli/src/bin.ts evidence …`. A user sees
one `✔`/`✖` line per run with its transcript path, `stale: <id>` lines, or the summary Markdown.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs evidence`. It copies
`fixtures/evidence/repo/` twice and makes each copy a git repo. In the first, on branch
`agent/1-probe`, it captures a passing run, an expected failure (`--expect-exit 1`), an output
assertion that fails and then passes under the same id; checks that the Stage 0 reader
`tools/lib/evidence-bundle.mjs` accepts the bundle and that every `sourceHash` equals
`tools/lib/source-hash.mjs`; asserts `rerun --check` and `summary`; commits a change to
`src/app.js` and asserts that `rerun --check` reports every run stale and that `rerun` makes it
current again. The second copy stays on `feature`, where `run` is refused and `rerun --check`
exits 0.

## Gotchas

- In GitHub Actions `GITHUB_HEAD_REF` names the PR branch; a test or drive that runs the CLI in a
  temp repo must drop it (and `GITHUB_ACTIONS`), or the CLI writes the bundle of the PR's issue.
- `rerun --check` also fails on stale runs, unlike `node tools/evidence.mjs rerun --check`, which
  leaves staleness to the gate check `evidence`.
- The bundle folder may hold only `evidence.json`, `review.json`, `criteria.json` (the proof
  criteria `ticket.mjs start` froze; Stage 0 validates it, the CLI only allows it) and the run
  transcripts, also for Stage 0; artifact files therefore live outside `.trellis/evidence/<N>/`.
- An unknown key in `evidence.json` is an error here; Stage 0 ignores it. A misspelt
  `expectOutput` would otherwise drop its assertion silently.
- `run` needs `--` before the command: options are positional throughout the CLI, so the command's
  own flags reach it verbatim.
