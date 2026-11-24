---
covers:
  - "packages/core/src/evidence*"
  - "packages/cli/src/evidence/**"
  - "packages/core/src/policy.*"
  - "packages/cli/src/policy/**"
  - "fixtures/evidence/**"
last_verified: 2026-11-24
status: verified
---

# evidence

## Sub-features

- Works on the git repository that contains the working directory, for the issue `N` of the branch
  `<branchPrefix><N>-…` (`GITHUB_HEAD_REF` instead, only inside GitHub Actions). `branchPrefix`
  comes from `.trellis/policy.json` at the repo root, read through `parsePolicy` and matched
  literally; messages name the pattern (`not on a ticket branch (bot/<N>-…)`). The bundle is
  `.trellis/evidence/<N>/evidence.json` with one `P<n>.txt` transcript per run; the format is the
  one `tools/evidence.mjs` writes, plus optional per-run `artifacts` (`screenshot`, `video`,
  `trace` with a relative `path` and an optional `chapter`). A run's optional `changeHash` (64
  lowercase hex characters, written by `tools/evidence.mjs`) is accepted and kept as read; the
  product neither writes nor compares it (#192).
- `evidence run <P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>` runs
  the command with bash at the repo root, stderr interleaved, in the proof environment, the same
  as Stage 0's: the parent's without `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and
  `GITHUB_ENTERPRISE_TOKEN` (exact, case-sensitive names), with
  `TRELLIS_APP_CONFIG=/dev/null/trellis-agent-app.json` whatever the parent sets (a path that
  cannot hold a file, so a proof cannot mint an App token, not even from the default config under
  `HOME`), `NO_COLOR=1`, `FORCE_COLOR=0`, `CI=1` and `TRELLIS_EVIDENCE_RUN=1`; `rerun` uses the
  same environment. It writes the transcript, replaces or adds the run, and records `exitCode` and
  `sourceHash`. Exit 0 exactly when the exit code is the expected one and the output regex (if
  any) matches the ANSI-stripped output.
- `evidence rerun` runs every stored command again and rewrites exit codes, transcripts and source
  hashes; exit 1 when a run no longer passes.
- `evidence rerun --check` writes nothing; exit 1 when a run no longer passes or its `sourceHash`
  differs from the current sources (`stale: <id>` per run).
- `evidence summary` prints the Markdown for a PR body: a table `id | claim | command | result`
  and the first 60 transcript lines per run.
- `evidence artifacts <P-id>` reads the transcript of run `<P-id>` and stores the files its
  `artifact: screenshot|video|trace <path>` lines name as that run's `artifacts`, replacing an
  earlier list, then prints `artifact: <P-id> <kind> <path>` per entry (a video adds
  `(<n> chapters)`). A line counts only when it is exactly that after ANSI codes and a trailing
  `\r` are stripped (`trellis drive web` prints them); indented lines, other kinds and `chapters:`
  lines are ignored. Entries keep transcript order; a path printed twice is one entry; paths are
  stored normalised (`./a//b.png` → `a/b.png`); `chapter` stays unset. Works on bundles of both
  writers: Stage 0's reader ignores the key and both `rerun`s keep it; `run` of the same id drops
  it. Refusals, each exit 1 with one line `evidence artifacts: <cause>; <fix>` and `evidence.json`
  byte-identical: off a ticket branch, no run `<P-id>`, no artifact line, an absolute path, a `..`
  segment, a backslash, control character or blank segment, a path that resolves outside the repo
  through a symlinked directory, a missing file, a directory, a symlink, an auto-numbered name
  (`screenshot-<k>`, `video-<k>`, `trace-<k>`), a path another run registered, an extension that
  does not fit the kind (`.png`, `.webm`, `.zip`), a file over 25 MiB, and a video whose
  `<stem>.chapters.json` is missing, a symlink, no regular file, outside the repo, over 25 MiB,
  invalid, or names another video (the file is checked before it is read). The first refusal in
  transcript order wins; nothing is written unless every entry passes.
- `evidence page` (no argument) writes `.trellis/.cache/evidence/<N>/evidence-<N>.html` and
  prints exactly `page: <path>`: one self-contained page with a header (issue,
  `git rev-parse --short HEAD`, the runs without artifacts by id), then per run with artifacts in
  id order its id, claim, command, exit and expected exit, and its artifacts in stored order: a
  video as
  `<video controls preload="metadata" src="data:video/webm;base64,…">` with its chapter list
  (`~m:ss` from `atMs`, seconds rounded down, labelled approximate; text, not links: the page has
  no script to seek), a screenshot as `<img src="data:image/png;base64,…">`, a trace as a
  `download="<P-id>-<file>"` link with the hint `npx playwright show-trace <P-id>-<file>`. No
  script, every `src`/`href` a `data:` URI, a CSP meta tag
  `default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'`, every text from
  the bundle and chapter files HTML-escaped; same bundle, files and `HEAD` give the same bytes.
  A page left by an earlier build is removed first, so neither
  `page: none (no run registered artifacts)` (exit 0, nothing written) nor a refusal leaves one.
  It checks every guarantee of
  `evidence artifacts` again, since CI builds it after re-running the proofs: extension fits the
  kind, no path registered twice (across runs or within one), a readable regular file inside the
  repo and no symlink, at most 25 MiB,
  the kind's first bytes (PNG signature, EBML `1A 45 DF A3`, zip `PK 03 04` or `PK 05 06`), a
  video's chapter file checked, parsed and naming the video; then all embedded files together at
  most 50 MiB (raw bytes before base64; the page is about a third larger). Each refusal is exit 1
  and one line `evidence page: <run> <kind> <path> <cause>; <fix>` (the total names the largest
  file); the first in run and stored order wins.
- Refusals, each with exit 1: off a `<branchPrefix><N>-…` branch (with the hint
  `node tools/ticket.mjs start <N>`; `rerun --check` exits 0 there instead), a missing or invalid
  policy (each problem, with the hint `trellis policy check`; also for `rerun --check`), outside a
  git repository (git's message, also for `rerun --check`), malformed arguments (with the usage),
  and an invalid bundle (every problem at once: key path, duplicate id, transcript path, stray file
  in the bundle folder, missing transcript).

## How to get to it (user POV)

On a ticket branch, run `trellis evidence run P1 "the claim" -- <command>` for each proof
criterion, `trellis evidence rerun --check` before pushing, and `trellis evidence summary` for the
PR body. After a proof that drives media (`trellis drive web … --name <name>`), run
`trellis evidence artifacts P<n>` to record its files and `trellis evidence page` to see them as
the reviewer will. During development the command is `node packages/cli/src/bin.ts evidence …`. A
user sees one `✔`/`✖` line per run with its transcript path, `stale: <id>` lines, the summary
Markdown, one `artifact:` line per registered file, or the `page:` line; the page opens in any
browser from the file system.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs evidence`. It copies
`fixtures/evidence/repo/` three times and makes each copy a git repo. The fixture's policy has
`branchPrefix: "bot/"`, which must differ from this repo's; the driver reads both prefixes from the
policy files. In the first copy, on branch `bot/1-probe`, it captures a passing run, an expected
failure (`--expect-exit 1`), an output assertion that fails and then passes under the same id;
checks that the Stage 0 reader `tools/lib/evidence-bundle.mjs` accepts the bundle and that every
`sourceHash` equals `tools/lib/source-hash.mjs`; asserts `rerun --check` and `summary`; commits a
change to `src/app.js` and asserts that `rerun --check` reports every run stale and that `rerun`
makes it current again. In the second copy, `run` is refused naming `bot/<N>-…` on `feature` (where
`rerun --check` exits 0 with nothing to re-run) and on a branch with this repo's prefix
(`agent/1-probe`); with `branchPrefix` removed from its policy, `rerun --check` is refused. The
third copy gets `fixtures/evidence/media/demo.mjs` at `media/demo.mjs`, a git-ignored copy of this
repo's `tools/` and a git-ignored `.trellis/.cache/`, and `origin/main` at its base commit; on
`bot/1-probe` it captures `node media/demo.mjs` as P1 (the script writes a 1×1 PNG of 70 bytes,
a 12-byte WebM header with its chapter file of two chapters and a 22-byte empty zip under fixed
names into `.trellis/.cache/drive/demo/` and prints their lines), asserts the exact output of
`evidence artifacts P1` and the three entries in `evidence.json`, that the Stage 0 reader accepts
the bundle and reads the entries, and that `node tools/evidence.mjs rerun` rewrites P1 and keeps
them. On that Stage 0 bundle `evidence artifacts P1` registers again and keeps P1's
`changeHash`, the product's `evidence rerun` keeps the list, and a new `evidence run P1` drops
it. A second proof, `node media/demo.mjs --auto-numbered`, prints `screenshot-1.png`:
`evidence artifacts P2` is refused and `evidence.json` stays byte-identical. With no run listing
artifacts, `evidence page` prints `page: none (no run registered artifacts)`. Then P3, whose claim
holds `<b>the</b>`, prints the media again and registers them; `evidence page` prints the page's
path, and the page holds one `<video`, one `<img`, one `download=`, both chapter titles in order,
the CSP tag, the claim only escaped, no `<script`, no `http:`/`https:` and only `data:` in
`src`/`href`; a second build is byte-identical (`cmp`); with `home.png` deleted the build is
refused naming P3 and the path, and the page is gone.

## Gotchas

- In GitHub Actions `GITHUB_HEAD_REF` names the PR branch; a test or drive that runs the CLI in a
  temp repo must drop it (and `GITHUB_ACTIONS`), or the CLI writes the bundle of the PR's issue.
- `evidence artifacts` checks the files only when it runs; `evidence page` checks them again. A
  proof's media are not committed: a fresh checkout lists `artifacts` whose files appear only once
  the proof ran there again (a `rerun`, or `gate-exec` in CI), so build the page after the proofs
  ran. The fixture media are synthetic (the WebM header is not playable); that a real recording
  plays is the `drive-web` feature's proof. Stage 0 runs on the repository it sits in (its
  `ROOT`), so a drive that runs `node tools/evidence.mjs` against a temp repo needs a copy of
  `tools/` there, git-ignored so that `sourceHash` stays the same for both writers, and an
  `origin/main` ref for Stage 0's `changeHash`.
- A temp repo for the CLI needs a valid `.trellis/policy.json`; without it every subcommand is
  refused, `rerun --check` included. Valid includes the code-owner keys: `codeOwner` without
  `agentPaths` (or the reverse) is refused, by Stage 0's validator too since #128, and so is an
  `identity.agent` other than `shared` or `app` (#125) or a `tracker.adapter` other than
  `github-labels` or `github-project` (#127), with the policy's key path in the message. A
  fixture policy may drop `board.owner` and `board.number` unless it names `github-project`.
- `rerun --check` also fails on stale runs, unlike `node tools/evidence.mjs rerun --check`, which
  leaves staleness to the gate check `evidence`.
- The bundle folder may hold only `evidence.json`, `review.json`, `criteria.json` (the proof
  criteria `ticket.mjs start` froze), `summary.md` (the agent's summary for the owner that
  `ticket.mjs ship` puts at the top of the PR body; Stage 0 validates both, the CLI only allows
  them) and the run transcripts, also for Stage 0; artifact files therefore live outside
  `.trellis/evidence/<N>/`.
- An unknown key in `evidence.json` is an error here; Stage 0 ignores it (so also anything wrong
  inside `artifacts`). A misspelt `expectOutput` would otherwise drop its assertion silently.
- The verdicts of both readers on a bundle are pinned by the shared cases in
  `fixtures/evidence/cases/` (`packages/cli/src/evidence/bundle-cases.test.ts` for the product,
  `tools/lib/evidence-bundle.test.mjs` for Stage 0; the README says how a case is named, which
  ones only the product rejects, and which disagreement waits for its ticket), and both readers
  accept every `.trellis/evidence/<N>/` record in this repository. A new rule for the bundle gets
  its case there, not an inline test.
- `run` needs `--` before the command: options are positional throughout the CLI, so the command's
  own flags reach it verbatim.
