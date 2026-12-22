---
covers:
  - "packages/core/src/evidence*"
  - "packages/core/src/session-usage*"
  - "packages/core/src/advisory-usage*"
  - "packages/core/src/change-key*"
  - "packages/core/src/post-merge-sample*"
  - "packages/cli/src/evidence/**"
  - "packages/core/src/policy.*"
  - "packages/cli/src/policy/**"
  - "fixtures/evidence/**"
last_verified: 2026-12-22
status: verified
---

# evidence

## Sub-features

- Works on the git repository that contains the working directory, for the issue `N` of the branch
  `<branchPrefix><N>-…` (`GITHUB_HEAD_REF` instead, only inside GitHub Actions). `branchPrefix`
  comes from `.aletha/policy.json` at the repo root, read through `parsePolicy` and matched
  literally; messages name the pattern (`not on a ticket branch (bot/<N>-…)`). The bundle is
  `.aletha/evidence/<N>/evidence.json` with one `P<n>.txt` transcript per run; the format is the
  one Stage 0's reader (`tools/lib/evidence-bundle.mjs`) reads, plus optional per-run `artifacts`
  (`screenshot`, `video`, `trace` with a relative `path` and an optional `chapter`). A run's
  `changeHash` (64 lowercase hex characters) is the **change key** of the branch, byte for byte
  the one Stage 0's
  `changeKey` (`tools/lib/change-key.mjs`, #263) computes on the same checkout (#192): every file
  the branch changes against its merge base with the policy's `base` (#923; under the gate the
  judge's policy's), else `refs/remotes/origin/main` (committed or not,
  untracked included, `.aletha/evidence/` and `.delos/receipts/` excluded, `isKeyed`, #869; Stage 0
  `keyedFiles` excludes the same two, #871, and the rest of `.delos/` counts), a text file by
  its hunks with 3 lines of
  context and the place each sits at, an added, deleted, binary or symlinked file by its whole
  sides, a submodule by `160000` and its commit (in the working tree the checked-out one, else the
  index's gitlink, as a merged tree holds it, #430). Pure hashing in
  `packages/core/src/change-key.ts`, git in `packages/cli/src/evidence/change-key.ts`. A local
  tracker inside the work tree also leaves out its own `.aletha/tasks/<N>.json` records: finishing
  or publishing a task must not invalidate its proofs. The judge's policy selects the adapter.
  A same-named tag does not hide a ticket branch. No other
  key is computed, here or in Stage 0 (#269): a run that holds the content key of #155 is stale.
- `evidence run <P-id> "<claim>" [--expect-exit <n>] [--expect-output <regex>] -- <command…>` runs
  the command with bash at the repo root, stderr interleaved, in the proof environment, the same
  as Stage 0's (both pinned to `fixtures/evidence/proof-env-cases.json`, #414): the parent's
  without the credentials the agent-session launcher withholds, every name matching
  `/^(GH|GITHUB)_\w*TOKEN$/` (case-sensitive; `GITHUB_PERSONAL_ACCESS_TOKEN` too), plus
  `GIT_CONFIG_PARAMETERS` and `SSH_AUTH_SOCK`, with `GH_CONFIG_DIR=/dev/null/aletha-gh-config`
  (`gh` finds no stored login and refuses to start) and
  `ALETHA_APP_CONFIG=/dev/null/aletha-agent-app.json` whatever the parent sets (a path that
  cannot hold a file, so a proof cannot mint an App token, not even from the default config under
  `HOME`), `NO_COLOR=1`, `FORCE_COLOR=0`, `CI=1` and `ALETHA_EVIDENCE_RUN=1`; `rerun` uses the
  same environment. It writes the transcript, replaces or adds the run, and records `exitCode`,
  `sourceHash` and `changeHash` (both computed after the command ran). Exit 0 exactly when the
  exit code is the expected one and the output regex (if any) matches the ANSI-stripped output.
- `evidence rerun [--refresh]` runs every stored command again and rewrites a run (transcript,
  `exitCode`, `sourceHash`, `changeHash`) only for a reason, by Stage 0's rule (`rewriteReason`
  in `packages/cli/src/evidence/rewrite.ts`, pure): `--refresh`, `no changeHash`,
  `the branch's change differs` (its `changeHash` is not the change key now; a run holding the
  content key of #155 counts here, in Stage 0 too),
  `exit code <old> → <new>`, `output matches /<regex>/ now` or `output no longer matches /<regex>/`
  (the `--expect-output` verdict of the fresh output against that of the stored transcript), in
  that order. Each run's line ends in `(transcript kept)` or `(transcript rewritten: <reason>)`. A
  kept run, transcript included, is not touched (bytes and mtime), and `evidence.json` is written
  only when a run was rewritten, so a rerun on an unchanged branch leaves a clean tree although a
  proof's output differs on every run. Exit 1 when a run no longer passes, kept or rewritten.
  `--refresh` with `--check` is refused before any proof runs:
  `evidence rerun: --refresh rewrites transcripts and --check writes nothing; pass one`.
- `evidence rerun --check` writes nothing; exit 1 when a run no longer passes or is stale, one
  line per stale run, judged before any proof runs: `stale: <id>, recorded without changeHash`,
  or `stale: <id>, the branch's own change differs from when it ran (its edit, or a merge of main inside or within 3 lines of its hunks; changeHash differs)`.
  A merge of `main` that changes other files, or other parts of the branch's files further than 3
  lines from its hunks, keeps every run current. On a ticket branch the count
  `evidence: <n> proofs pass, <m> fail` follows the runs, as Stage 0's last line (#61;
  `rerun-cases.test.ts` pins both); the stale summary, if any, comes after it.
- Two `run` calls on the same ticket may overlap (#542): the proofs run side by side, and each
  write re-reads the bundle under the lock `.aletha/.cache/evidence/<N>/lock` (Stage 0's lock
  too), upserts its run by id, writes the transcript and renames a temp file over
  `evidence.json`, so neither run is lost. `rerun` merges only the runs it rewrote into the bundle
  as re-read, and drops the rewrite of a run another `run` replaced meanwhile
  (`<id>: rewrite dropped; a run of <id> was captured while rerun ran, and it stays`); `artifacts`
  registers under the same lock. A lock of a live pid is waited for up to 10 s, then refused
  (`<lock> is held by pid <pid> for more than 10 s`, with `rm <lock>` for a pid that is no
  evidence run); one of a dead pid or without a pid is refused at once with `rm <lock>`.
- `evidence check` (#400) judges the record as data: it runs no proof and writes nothing to the
  working tree. On the ticket branch the record must exist under the current evidence root
  (`.aletha/evidence/<N>/evidence.json is missing; capture each proof criterion: aletha evidence run <P-id> "<claim>" -- <command>`;
  a folder under a former root such as `.trellis/evidence/` is no evidence), parse (an invalid
  record is refused as below, a missing transcript file included) and hold at least one run; every
  run must have passed against its stored transcript and carry the branch's change key. One line
  per problem, exit 1:
  `.aletha/evidence/<N>/evidence.json: <id>: exit 1, expected 0; capture it again: aletha evidence run <id> "<claim>" -- <command>`
  (or `output does not match /<regex>/`), and
  `.aletha/evidence/<N>/evidence.json: <id>: stale, <reason as for rerun --check>; re-run: aletha evidence rerun`.
  Otherwise `evidence ok: <n> run(s) of #<N>`, exit 0. Off a ticket branch it prints
  `evidence ok: branch "<name>" is not <branchPrefix><N>-…`, and inside a proof run (the variable
  `ALETHA_EVIDENCE_RUN` that `run` and `rerun` set for the proof command)
  `evidence ok: inside an evidence run`, both exit 0. Only the branch's own record is read (#229).
  Under the gate (`ALETHA_GATE_JUDGE` set by `gate run`) the branch prefix comes from the policy
  in the judge's directory, not from the judged checkout's own, so a branch cannot rename itself
  out of the check; a judge without a usable policy is refused naming that file, and so is a
  value that is no absolute path (`evidence check: ALETHA_GATE_JUDGE must be an absolute path, got "<value>"; aletha gate run sets it, outside the gate unset it`).
  The pure rule is `evidenceRunProblems` in `packages/core/src/evidence.ts`; the gate's built-in
  `aletha/evidence` runs this command (feature map `gate-run`). `aletha receipt check` (#875,
  `docs/architecture/delos-receipt.md`) shares this branch and judge rule: `ticketBranch` and
  `judgeRoot` in `packages/cli/src/evidence/repo.ts`, reached through the module's `index.ts` with
  `EVIDENCE_RUN_ENV` and `branchChangeKey`; its lines start with `receipt ok: ` instead.
- `evidence summary` prints the Markdown for a PR body: a table `id | claim | command | result`
  and the first 60 transcript lines per run.
- `evidence artifacts <P-id>` reads the transcript of run `<P-id>` and stores the files its
  `artifact: screenshot|video|trace <path>` lines name as that run's `artifacts`, replacing an
  earlier list, then prints `artifact: <P-id> <kind> <path>` per entry (a video adds
  `(<n> chapters)`). A line counts only when it is exactly that after ANSI codes and a trailing
  `\r` are stripped (`aletha drive web` prints them); indented lines, other kinds and `chapters:`
  lines are ignored. Entries keep transcript order; a path printed twice is one entry; paths are
  stored normalised (`./a//b.png` → `a/b.png`); `chapter` stays unset. Works on bundles of both
  writers: Stage 0's reader ignores the key and both `rerun`s keep it; `run` of the same id drops
  it. Refusals, each exit 1 with one line `evidence artifacts: <cause>; <fix>` and `evidence.json`
  byte-identical: off a ticket branch, no run `<P-id>`, no artifact line, an absolute path, a `..`
  segment, a backslash, control character or blank segment, a path inside `.aletha/evidence/`
  after normalising, in any case (the bundle folder holds no media; the fix names
  `.aletha/.cache/drive/`, #773), a path that resolves outside the repo
  through a symlinked directory, a file whose real path lies in `.aletha/evidence/` (reached
  through a symlinked directory; the same fix), a missing file, a directory, a symlink, an auto-numbered name
  (`screenshot-<k>`, `video-<k>`, `trace-<k>`), a path another run registered, an extension that
  does not fit the kind (`.png`, `.webm`, `.zip`), a file over 25 MiB, and a video whose
  `<stem>.chapters.json` is missing, a symlink, no regular file, outside the repo, over 25 MiB,
  invalid, or names another video (the file is checked before it is read). The first refusal in
  transcript order wins; nothing is written unless every entry passes.
- `evidence comment --page-url <url> --sha <commit> --pr <number>` (#1202) writes the one comment on
  a pull request that links its evidence page; the installed workflow runs it from the default branch
  in the job `evidence-link` with `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, `GITHUB_RUN_ID` and
  `GITHUB_SERVER_URL` from the environment. The URL is untrusted: only an artifact of this run in this
  repository passes, and the comment is built from ids alone. It updates the comment with its marker
  that `github-actions[bot]` wrote, never another author's; with an empty URL that comment says there
  is no page for this commit, and without one nothing is written. A refused input or request is one
  `evidence comment: …` line and exit 1. `packages/cli/src/evidence/comment.test.ts` proves it against
  a stub `fetch`; it needs GitHub, so it is not driven.
- `evidence page` (no argument) writes `.aletha/.cache/evidence/<N>/evidence-<N>.html` and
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
  repo, outside `.aletha/evidence/` by its real path, and no symlink, at most 25 MiB,
  the kind's first bytes (PNG signature, EBML `1A 45 DF A3`, zip `PK 03 04` or `PK 05 06`), a
  video's chapter file checked, parsed and naming the video; then all embedded files together at
  most 50 MiB (raw bytes before base64; the page is about a third larger). Each refusal is exit 1
  and one line `evidence page: <run> <kind> <path> <cause>; <fix>` (the total names the largest
  file); the first in run and stored order wins.
- Evidence audit, pure part (#1108, `packages/core/src/evidence-audit.ts`): only
  `aletha evidence audit` (map `evidence-audit.md`) reads it, and no stored run, gate or review
  verdict changes.
  `buildEvidenceAuditQuestion(run, transcript, { strip, match })` gives `{ id, request }`: one Noul
  question named `demonstrated` with fixed instructions, and a `state` that is JSON of exactly
  `claim`, `command` and `transcript`, all untrusted data; the run's id, pattern, hashes, paths,
  artifacts and every other run stay out. Budgets are fixed (`EVIDENCE_AUDIT_LIMITS`):
  `JSON.stringify(request)` takes at most 16384 UTF-8 bytes (the model name comes on top), and a
  transcript is kept whole only with at most 40 lines. Otherwise the excerpt of the
  control-stripped text holds, in source order and each line once, the lines of the first
  `expectOutput` match (flag `m`, as `runFailure`, across lines too) and the longest run of last
  lines, at most 40, that fits; `[<n> lines omitted]` (`[1 line omitted]`) stands for each gap.
  Claim, command and lines are never cut. The pattern is evaluated only by the injected `match`
  (the IO boundary bounds it), only when lines are left out. No question, as `{ id, skipped }`:
  `claim does not fit`, `command does not fit`, `matcher refused` (also for a match outside the
  text), `matched lines do not fit`, `last line does not fit`. `readEvidenceSupport(id, result)`
  reads the matched answer by `readNoul`: `supported` strictly above 0.7, `not shown` strictly
  below 0.3, else `unsure`, with the id and the unrounded probability; a skipped call, an invalid
  response or a probability outside 0 to 1 is `{ id, skipped }` without a probability. A score is
  advice, never a verdict or waiver. The drive does not reach it;
  `packages/core/src/evidence-audit.test.ts` pins every case.
- Evidence audit preparation, committed snapshot only (#1109,
  `packages/cli/src/evidence/audit-source.ts`, `audit-git.ts`, `audit-scan.ts`; trust boundary in
  `docs/architecture/evidence.md`, "Evidence audit inputs"): `prepareEvidenceAudit` of
  `@aletha/cli` returns the questions above for the runs committed at the `HEAD` it resolved once,
  with `issue`, `commit`, proof ids, `digest` and the base policy's `decisionModel` as
  `destination` beside them (never in a request), or `{ skipped }` with a fixed reason. It sends
  nothing itself; only `aletha evidence audit` (map `evidence-audit.md`, its own drive) sends what
  it released, with the checked base policy that `prepareTrustedEvidenceAudit` hands over
  internally, and stages the usage of each request for the prepared `issue` (#1139), never the
  bundle. No proof runs, and `run`, `rerun`, `check` and the gate are unchanged. Only the
  policy at `refs/remotes/origin/main` opts in (protected, with a
  `decisionModel`); proof runs, the gate, CI and the local tracker skip; a hosted provider needs
  the caller's `authorizeHosted`. Inputs are git objects of that commit, never the work tree,
  index, a symlink or a later commit; any unsafe input, unsafe pattern, secret-shaped text (Stage
  0's families, kept equal by `audit-scan.test.ts`) or failed scan skips the whole result. The
  drive does not reach it; `audit-source.test.ts` pins every case on scratch histories.
- Evidence audit offline evaluation (#1111, `docs/architecture/evidence.md`, "Evidence audit
  offline evaluation"): `fixtures/evidence/audit-eval.json` references seven merged proof runs
  of this repository by issue, proof id and sha256, pairs each claim with its own transcript and
  with one of another issue, and replays synthetic answers keyed by the sha256 of each exact
  request. `packages/cli/src/evidence/audit-eval.test.ts` reads the runs by path, releases the
  originals through `prepareEvidenceAudit` on a scratch commit of their bytes and asks them
  through `auditEvidence`, builds the swaps in memory with the same projection, matcher and scan,
  sends each request once through `decide` to an in-memory transport and prints only the
  aggregate (`audit replay: 7 pairs, …`, ending in `model accuracy: not measured`). Recipe:
  `pnpm exec vitest run --config vitest.config.ts packages/cli/src/evidence/audit-eval.test.ts`.
  A changed projection or source byte changes a request's sha256, and the evaluation refuses
  (`unmatched replay key`, `digest mismatch`) until the manifest is updated by hand. The drive
  does not reach it.
- Evidence audit consumer, K-3's post-merge sample order (#1112, `docs/architecture/metrics.md`,
  "Post-merge sample order"): `orderPostMergeSample` of `@aletha/core` takes `auditEvidence`'s
  reports as returned and orders a caller's draw of merged changes by each change's lowest
  unrounded probability, bound to a bundle of its `evidence_issues` only by issue, the #1109
  `digest` read at the merged commit (`prepareEvidenceAudit`, which sends nothing) and a proof id
  of that record. It asks, reads and writes nothing, and without a usable score returns the draw.
  `packages/cli/src/evidence/post-merge-sample.test.ts` audits a scratch history with an
  in-memory replay, squash-merges it and orders `aletha metrics changes` output with no further
  request; a switched-off policy keeps the draw. The drive does not reach it.
- Local mode (#925, `docs/architecture/local-mode.md`): every command keeps its files under the
  state root (`stateRoot`, read in `ticketBranch`): the work tree when it holds
  `.aletha/policy.json` (then everything above holds byte for byte), else the repository's local
  folder when that holds one. There lie the policy that names the branch prefix and `base`, the
  bundle, its transcripts and `usage.jsonl`, the lock and the page, at the same relative paths;
  `evidence.json` keeps its relative `transcript` values. The branch, the change key and a
  proof's working directory stay the work tree's (`run` started in a subfolder runs the proof at
  the work tree's top). A stored artifact path under `.aletha/` is looked up in the state root,
  any other in the work tree. Messages name a file in the local folder by its absolute path: the
  run lines (`→ <local folder>/.aletha/evidence/<N>/P1.txt`), the missing record, `check`'s
  problem lines, a missing transcript, `artifacts`' refusals for an unknown run and a transcript
  without artifact lines, `page: <local folder>/.aletha/.cache/evidence/<N>/…`, the lock, and an
  invalid bundle as `the evidence bundle in <local folder> is invalid:`. Under a
  local gate (`ALETHA_GATE_JUDGE` the local folder, the check run in the work tree) `check`
  judges the local folder's bundle; a relative `ALETHA_HOME` in a work tree without its own
  policy is refused (`ALETHA_HOME must be an absolute path, got "<value>"`), on and off a ticket
  branch and under the gate too (`evidence check` and `receipt check` then exit 1 instead of
  passing with their reason): the state root cannot be named.
- Refusals, each with exit 1: off a `<branchPrefix><N>-…` branch (with the hint
  `node tools/ticket.mjs start <N>`; `rerun --check` exits 0 there instead), a missing or invalid
  policy (each problem, with the hint `aletha policy check`; also for `rerun --check`), outside a
  git repository (git's message, also for `rerun --check`), malformed arguments (with the usage),
  an invalid bundle (every problem at once: key path, duplicate id, transcript path, stray file in
  the bundle folder, missing transcript; #915: any entry directly under `.aletha/evidence/` but a
  ticket folder `<N>/`, and under `.delos/receipts/` any entry but a regular file `<N>.json` or
  `<N>.bundle.json`, each as
  `<path>: unexpected file|directory|entry; <root> holds only …. Fix: remove it: rm [-r] <path>`,
  also before the first run; Stage 0's reader refuses the same entries with the same lines, #955,
  pinned by `unkeyed-roots.test.ts`), and a base ref that cannot be found for `run`, `rerun`,
  `rerun --check` and `check` (the change key needs the merge base; git's message and, for
  `refs/remotes/origin/main` without a `base` in the policy, `fetch it: git fetch origin main`, for
  another ref under `refs/remotes/<remote>/<branch>` `git fetch <remote> <branch>`, for any other
  ref `create it, or name another ref as base in .aletha/policy.json`; `run` and `rerun` refuse
  before any proof runs, nothing written).

## How to get to it (user POV)

On a ticket branch, run `aletha evidence run P1 "the claim" -- <command>` for each proof
criterion, `aletha evidence check` to see whether the record still holds (it runs nothing),
`aletha evidence rerun --check` before pushing, and `aletha evidence summary` for the
PR body. After a proof that drives media (`aletha drive web … --name <name>`), run
`aletha evidence artifacts P<n>` to record its files and `aletha evidence page` to see them as
the reviewer will. During development the command is `node packages/cli/src/bin.ts evidence …`. A
user sees one `✔`/`✖` line per run with its transcript path, `stale: <id>` lines, the summary
Markdown, one `artifact:` line per registered file, or the `page:` line; the page opens in any
browser from the file system.

## Driving it with the CLI harness

`aletha evidence audit` has a drive of its own, `drive.mjs evidence-audit` (map
`evidence-audit.md`); this one does not call it. Run
`node .agents/skills/verify-aletha/scripts/drive.mjs evidence`. It copies
`fixtures/evidence/repo/` three times and makes each copy a git repo. The fixture's policy has
`branchPrefix: "bot/"`, which must differ from this repo's; the driver reads both prefixes from the
policy files. In the first copy, with `origin/main` at its base commit and on branch
`bot/1-probe`, it captures a passing run, an expected failure (`--expect-exit 1`), an output
assertion that fails and then passes under the same id; checks that the Stage 0 reader
`tools/lib/evidence-bundle.mjs` accepts the bundle and that every `changeHash` is Stage 0's change
key (`changeKey` of `tools/lib/change-key.mjs`; `sourceHash` is the CLI's alone since #402, and
the readers check only its format); asserts `rerun --check` and `summary`; commits a change to
`src/app.js` and asserts that `rerun --check` reports every run stale and that `rerun` makes it
current again, each line naming `the branch's change differs` (Stage 0 computes the same keys).
Then the branch edits line 15 of `src/notes.txt`, `rerun` captures it and the evidence is
committed; `main` edits line 2 (12 unchanged lines away) and the branch merges it:
`rerun --check` stays green, Stage 0's change key is still every run's `changeHash`, and `rerun`
keeps every run (`(transcript kept)`, `git status --porcelain -- .aletha/evidence` empty);
`main` edits line 12 (two unchanged lines between) and the branch merges it: `rerun --check`
reports every run stale, naming the branch's own change, `rerun` rewrites every run naming
`the branch's change differs`, `rerun --refresh` rewrites them again naming `--refresh`, and
`rerun --check --refresh` is refused. Along the way it asserts `evidence check`: red on the
ticket branch before any run (`evidence.json is missing`), red naming the record, `P3` and its
capture after the failed output assertion, `evidence ok: 3 run(s) of #1` once every run passes,
red with a `stale` line per run after the change to `src/app.js`, green again after `rerun`.
Before that edit, `evidence check` accepts a scratch `usage.jsonl` mixing a session with unknown
and measured advisory calls. A foreign ticket and a malformed output count on the third line each
exit 1 separately; the driver checks the entire message, including the path and `line 3`, with no
call data. It removes the scratch file before continuing. Then
(#915) it writes the receipt pair `.delos/receipts/1.json` and `1.bundle.json`: `evidence check`
stays `evidence ok: 3 run(s) of #1`; with `.aletha/evidence/evil.mjs` and
`.delos/receipts/evil.mjs` added it exits 1 naming each with its fix
(`Fix: remove it: rm .aletha/evidence/evil.mjs`, `Fix: remove it: rm .delos/receipts/evil.mjs`),
and once both are removed it is `evidence ok: 3 run(s) of #1` again. Then
P4's proof waits on a FIFO that opens only after a whole `run P5` ended (by event, not by sleep):
both pass, `evidence.json` lists P1 to P5, `.aletha/.cache/evidence/1/` is empty, and Stage 0
accepts the bundle. In the second copy, `run`
is refused naming `bot/<N>-…` on `feature` (where
`rerun --check` exits 0 with nothing to re-run and `check` prints
`evidence ok: branch "feature" is not bot/<N>-…`) and on a branch with this repo's prefix
(`agent/1-probe`); with `branchPrefix` removed from its policy, `rerun --check` is refused. The
driver takes `ALETHA_EVIDENCE_RUN` and `ALETHA_GATE_JUDGE` out of the CLI's environment for the
drive, because the proof that drives this feature is itself a proof run. The
third copy gets `fixtures/evidence/media/demo.mjs` at `media/demo.mjs`, a git-ignored copy of this
repo's `tools/` and a git-ignored `.aletha/.cache/`, and `origin/main` at its base commit; on
`bot/1-probe` it captures `node media/demo.mjs` as P1 (the script writes a 1×1 PNG of 70 bytes,
a 12-byte WebM header with its chapter file of two chapters and a 22-byte empty zip under fixed
names into `.aletha/.cache/drive/demo/` and prints their lines), asserts the exact output of
`evidence artifacts P1` and the three entries in `evidence.json`, that the Stage 0 reader accepts
the bundle and reads the entries, and that `node tools/evidence.mjs rerun --refresh` rewrites P1
(a plain Stage 0 `rerun` keeps a run whose `changeHash` is current byte-identical) and keeps
them. On that Stage 0 bundle `evidence artifacts P1` registers again and keeps P1's
`changeHash`, the product's `evidence rerun` keeps the list, and a new `evidence run P1` drops
it. A second proof, `node media/demo.mjs --auto-numbered`, prints `screenshot-1.png`:
`evidence artifacts P2` is refused and `evidence.json` stays byte-identical; so are
`evidence artifacts P4` for a proof that prints `./.Aletha/Evidence/1/home.png` (refused for the
evidence folder, whatever the case, before the file is looked for) and `evidence artifacts P5`
for a proof that writes `.aletha/evidence/2/home.png` (another ticket's folder, so the root and
the bundle of issue 1 stay valid), links `media/ev` to that folder and prints `media/ev/home.png`
(refused for its real path). With no run listing
artifacts, `evidence page` prints `page: none (no run registered artifacts)`. Then P3, whose claim
holds `<b>the</b>`, prints the media again and registers them; `evidence page` prints the page's
path, and the page holds one `<video`, one `<img`, one `download=`, both chapter titles in order,
the CSP tag, the claim only escaped, no `<script`, no `http:`/`https:` and only `data:` in
`src`/`href`; a second build is byte-identical (`cmp`); with `home.png` deleted the build is
refused naming P3 and the path, and the page is gone.
Last (#925, local mode), a copy of `fixtures/evidence/repo` without its `.aletha/` becomes a git
repository on `trunk` with no remote, and its local folder under a temp `ALETHA_HOME` gets the
fixture's policy with `base: refs/heads/trunk`, by hand. On `<prefix>1-probe`: `evidence check`
names the missing record by its path in the local folder; `run P1` (a `grep` in the work tree)
and `run P2` (`cd "$(aletha local path)"` and the media fixture, as `aletha drive web` writes
there) print their transcripts' absolute paths in the local folder; `check` is
`evidence ok: 2 run(s) of #1`, `rerun --check` passes both, `summary` lists both,
`artifacts P2` registers the three `.aletha/.cache/drive/demo/` files from the local folder, and
`page` prints the page's absolute path there, with the same content checks as above. The work
tree's `git status --porcelain` stays empty and it gets no `.aletha/`. The temp home is shown as
`<home>` in the transcript.

## Gotchas

- In GitHub Actions `GITHUB_HEAD_REF` names the PR branch; a test or drive that runs the CLI in a
  temp repo must drop it (and `GITHUB_ACTIONS`), or the CLI writes the bundle of the PR's issue.
- `evidence artifacts` checks the files only when it runs; `evidence page` checks them again. A
  proof's media are not committed: a fresh checkout lists `artifacts` whose files appear only once
  the proof ran there again (a `rerun`, or `gate-exec` in CI), so build the page after the proofs
  ran. The fixture media are synthetic (the WebM header is not playable); that a real recording
  plays is the `drive-web` feature's proof. Stage 0 runs on the repository it sits in (its
  `ROOT`), so a drive that runs `node tools/evidence.mjs` against a temp repo needs a copy of
  `tools/` there (its `run`, `rerun` and `summary` run that copy's `tools/vendor/aletha.mjs`,
  #402), git-ignored so that it is no change of the branch, and an `origin/main` ref for the
  `changeHash`.
- A temp repo for the CLI needs a valid `.aletha/policy.json`; without it every subcommand is
  refused, `rerun --check` included. Valid includes the code-owner keys: `codeOwner` without
  `agentPaths` (or the reverse) is refused, by Stage 0's validator too since #128, and so is an
  `identity.agent` other than `shared` or `app` (#125), a `tracker.adapter` other than
  `github-labels`, `github-project` or `local` (#127, #921), or a `base` that is no full ref
  name (#921), with the policy's key path in the message. A fixture policy may drop `board.owner`
  and `board.number` unless it names `github-project`, `board` itself with `tracker.adapter`
  `local` (#921), and `autoMerge.override` while its `autoMerge.enabled` is `false` (#463) or beside a level of 3 or 4
  (#1216).
  No `decisionModel` is needed (#1073); the CLI validates it if present but never asks a model
  to judge evidence.
- `rerun --check` also fails on stale runs, unlike `node tools/evidence.mjs rerun --check`, which
  leaves staleness to the gate row `evidence`.
- `evidence check` has the rules of Stage 0's former gate check `evidence` that any repository
  has, and is this repository's row `evidence` since #403. It lacks this repository's own: the
  frozen `criteria.json` and criteria coverage, the `summary.md` lint and requirement, and the
  rule that no stored proof runs the test suite run as the row `proof-rules`
  (`tools/gate/checks/proof-rules.mjs`). A run holding the content key of #155 is stale.
  `packages/cli/src/evidence/check.test.ts` pins the product's verdict per run on the shared
  valid cases and on failed and stale runs, which it held to Stage 0's `checkRuns` until #403.
- `evidence check` needs `refs/remotes/origin/main` like `run` (the change key), and an invalid
  policy is refused; neither is a pass.
- A caller can force `evidence check` green, the first three as the row `proof-rules` (and Stage 0's former check): any non-empty
  `ALETHA_EVIDENCE_RUN`, a detached `HEAD`, `GITHUB_ACTIONS=true` with a `GITHUB_HEAD_REF`
  that is no ticket branch, or, run by hand, an `ALETHA_GATE_JUDGE` naming a directory whose
  policy has another prefix (`gate run` sets its own over an inherited one). A job that judges
  someone else's branch sets these itself.
- `node tools/evidence.mjs` hands `run`, `rerun` and `summary` to this CLI (the vendored bundle of
  its checkout, #402) after this repository's own rules, and checks what it wrote. That its
  `rerun` and this one keep and rewrite the same runs is pinned by the cases in
  `packages/cli/src/evidence/rerun-cases.test.ts`: each builds a git history and a record, runs
  `tools/evidence.mjs` (its vendored CLI a shim that starts this checkout's `bin.ts`) in one copy
  and the product in another, and compares lines, exit codes, which files of the record folder
  each writes (a file counts as written when its bytes or its mtime changed), and the bytes of
  `evidence.json` and of every transcript whose proof prints the same on each run; `--check` there
  is Stage 0's own. A change to the rule (`rewrite.test.ts`) gets its case there. Its repos turn
  off git's automatic maintenance (`maintenance.auto false`, `gc.auto 0`): the detached
  `git maintenance run --auto` after a commit removes `.git/objects/maintenance.lock` while a copy
  of the repo may be reading it (#911).
- A temp repo for `run` and `rerun` needs `refs/remotes/origin/main` (`git update-ref`), or they
  are refused. That both writers compute the same `changeHash` is pinned by the cases in
  `packages/cli/src/evidence/change-key.test.ts` (Stage 0's module imported by URL: changed line,
  edits of `main` within and beyond 3 lines, moved hunk, rename, delete, binary, invalid UTF-8,
  mode change, symlink, a file turned into a symlink, a submodule gitlink, 250 files, untracked
  and uncommitted files, a hand-resolved conflict, nothing changed); a change to either side's key
  gets its case there. The test also checks that a copy from the cached template starts with the
  same base commit, clean index and disabled automatic maintenance as the original checkout,
  without picking up edits made there. Stage 0's own trial merge (`mergeKeepsKey`) predicts stale for a branch
  that adds a gitlink although both keys stay equal: it reads the gitlink from the merged tree,
  the key from disk.
- The bundle folder may hold only `evidence.json`, `review.json`, `criteria.json` (the proof
  criteria `ticket.mjs start` froze), `summary.md` (the agent's summary for the owner that
  `ticket.mjs ship` puts at the top of the PR body; Stage 0 validates both, the CLI only allows
  them), `usage.jsonl` (the stop hook's session snapshots and optional advisory calls; the CLI
  validates both against the mixed contract and calls against ticket N, reporting problems as
  `.aletha/evidence/<N>/usage.jsonl: line <n>: …` without repeating call data; Stage 0 admits the
  file since #637 without reading its lines), `rounds.jsonl` (gated stops and red pre-push runs, #863,
  `docs/architecture/break-rate.md`; the CLI refuses a file whose lines `parseRoundsFile`
  refuses, each named `.aletha/evidence/<N>/rounds.jsonl: line <n>: …`; Stage 0 admits it
  since #870 without reading the lines) and the run transcripts, also for Stage 0; artifact files
  therefore live outside `.aletha/evidence/<N>/`. The policy key `usage` (`"commit"`, the default,
  or `"local"`) decides whether the stop hook writes there or under `.aletha/.cache/usage/`; it
  never moves `rounds.jsonl`. A `usage.jsonl` or `rounds.jsonl` that is no regular file (a
  directory) is named as an `unexpected entry`, never read. `@aletha/core` exports both names
  (`USAGE_FILE`, `ROUNDS_FILE`); the stop hook's work-tree fingerprint leaves those two files out
  (#865, `docs/architecture/session-start.md`).
- An unknown key in `evidence.json` is an error here; Stage 0 ignores it (so also anything wrong
  inside `artifacts`). A misspelt `expectOutput` would otherwise drop its assertion silently.
- The verdicts of both readers on a bundle are pinned by the shared cases in
  `fixtures/evidence/cases/` (`packages/cli/src/evidence/bundle-cases.test.ts` for the product,
  `tools/lib/evidence-bundle.test.mjs` for Stage 0; the README says how a case is named, which
  ones only the product rejects, and which disagreement waits for its ticket), and both readers
  accept every `.aletha/evidence/<N>/` record in this repository. A new rule for the bundle gets
  its case there, not an inline test.
- `run` needs `--` before the command. The first two words are the proof id and claim, even when
  the claim looks like a flag. Only the words between the claim and `--` supply expectations.
  A single command argument is a shell script; several are quoted as separate words and joined.
- Everything this feature writes or reads in the working tree uses the one current root,
  `EVIDENCE_ROOT`: a stray directory under a former root (`EVIDENCE_ROOTS` after it) is never
  evidence here, and a bundle whose transcripts name a former root is refused
  (`runs.<i>.transcript: must be "<current root><N>/P<n>.txt"`). Only readers of git history
  (`metrics`, `correct collect`) take the former roots, each bundle validated against its own root
  (`parseEvidenceBundle(…, root)`, #448).
- #1229 lets the cockpit judge a head nobody checked out: `commitChanges` in `change-key.ts` gives the
  key `branchChangeKey` gives for the same commit, from git objects only, and `embeddedMedia` in
  `page.ts` is the reading half of `evidence page`. A video on the page now has a name for screen
  readers (`aria-label`), and control and direction characters of a path or chapter title are shown
  as `\u{…}`; everything else of the page is as before.
- #1231 split the secret patterns of `evidence audit` out as `replaceSecrets`, which `correct
session` redacts with. What the audit finds and sends is unchanged.
