# Evidence in CI and frozen proof criteria

- **CI fails closed.** A CI step that runs a check also asserts the check's result line, so a
  check that exits 0 without doing anything (an old Node without `import.meta.main`, a stubbed
  script) turns the step red: the gate steps of `gate` and `gate-exec` require `gate: GREEN` as
  their last line. The `protected-paths` job requires one of two result lines: the line
  `no protected paths touched (<n> files checked)` with `<n>` equal to the listed paths, or
  `protected paths touched; …`. The evidence re-run and coverage steps (#61) require the last line
  to match the pattern each holds in `line='…'`: `evidence: <n> proofs pass, 0 fail` (`n` ≥ 1;
  `rerun --check` always ends with the count `evidence: <n> proofs pass, <m> fail`) or
  `evidence: not on a ticket branch (<branchPrefix><N>-…), nothing to re-run`, and
  `coverage: proof criteria are …` or `coverage: not on a ticket branch (…), nothing to check`
  (the wording of the product's messages, #119); the tests
  of both tools read the pattern from `gate.yml` and pin their lines to it.
  The product's `aletha evidence rerun --check` prints the same count line after its runs, and its
  stale summary after that; CI does not run it: `tools/evidence.mjs rerun --check` stays Stage 0's
  (#402), so a stale record whose runs pass ends on the count line there, and only the gate row
  `evidence` judges staleness (since #403 the built-in `aletha/evidence`; `gate-exec` does not). CI installs with
  `--ignore-scripts`, so no lifecycle script from an unprotected `package.json` runs.
- **Evidence re-runs in CI.** Both jobs check out the PR head commit, not the merge ref.
  `gate-exec` runs `node tools/evidence.mjs rerun --check` (exit code and output, no hash);
  `gate` runs `ticket.mjs coverage --root pr` from the base's tools. **When a proof is current.**
  Each run records `changeHash` and the review record `changedHash`, both a key of the branch's
  own change (`changeKey` in `tools/lib/change-key.mjs`, #263), and the `evidence` and `review`
  checks compare only that. The **change key** covers every file the branch changes against its
  merge base with origin/main, in the product with the policy's `base` when it names one (#923;
  under the gate the judge's policy's, as for the branch prefix; a ref that cannot be found is
  refused naming it, with `git fetch` only for a ref under `refs/remotes/`) (committed or not,
  untracked included, evidence folder excluded):
  a text file by the hunks of a blob-to-blob `git diff` of the merge base's version against the
  current one (the working-tree side written to the object database first, so it is what is on
  disk, whatever the index says) with 3 lines of context (`CONTEXT_LINES`), each hunk header
  reduced to `@@` and the number of the place in the merge base's version that holds the hunk's
  old lines (so moving an edit to another place with the same lines around it changes the key),
  every other line verbatim (whitespace included), plus its mode on both sides; an added file by
  its whole content, a deleted one by the merge base's version, a binary file (a NUL byte or a
  byte sequence that is not UTF-8 on either side, which a UTF-8 reader could not tell apart), a
  symlink or a type change by both sides whole. A submodule's side is `160000` and its commit, in
  the working tree the checked-out one (else the index's gitlink), so the working tree and a
  merged tree key it alike (#430). A blob-to-blob diff has no path, so no
  attribute shapes it; every diff option config could change is pinned (`DIFF_OPTIONS`), the
  user's and the system's attributes files are off, and `GIT_DIFF_OPTS` and `GIT_EXTERNAL_DIFF`
  are removed. Only the repo's own `.gitattributes` and a clone's `.git/info/attributes` still
  shape the blobs (line endings, filters), as they do for every commit; a difference there between
  a laptop and CI can only make a record stale, never current. Locally, before a merge of `main`,
  the base is the old fork point; in CI, after it, the merged `main` commit. Both diffs show the
  branch's hunks; they differ when `main` changed a line inside or within 3 lines of one, and
  rarely also further away (a deletion between two hunks that joins them, a new copy of a hunk's
  old lines above it), and are equal otherwise. So a run or a review goes stale on an edit on the
  branch, a change in the set of its files, a merge of `main` that changes a line inside or within
  3 lines of a hunk, a conflict resolved by hand, or a `main` change to a file the branch deletes,
  a binary file or a symlink. It stays current when `main` moves anywhere else, in other files or
  in other parts of the same file, merged cleanly or not merged yet, so "Update branch" keeps the
  gate green. Three lines are
  what a reviewer is handed (`git diff origin/main...HEAD`, GitHub's PR view): a `main` edit inside
  what the reviewer read asks for a new round, one outside it does not. On 2026-11-22 and 23,
  merges of `main` into ticket branches touched a file the branch also changed 28 times, and each
  made proofs and review stale; under the change key 22 stay current, and the 6 that do not are the
  3 conflicts and 3 edits within 3 lines (the "collisions" tests in
  `tools/lib/change-key.test.mjs` rebuild three of them).
  **What that gives up:** a proof or a review is not repeated when `main` changes another part of
  a file the PR changes, exactly as it is not repeated when `main` changes another file (#155). A
  proof that passed against an older `main` is not re-run by the `evidence` check when `main`
  changes something it depends on away from the branch's hunks, and no reviewer reads the merged
  file again. What still catches a bad combination: `gate-exec` re-runs every proof on the PR head,
  and the ruleset requires the branch to be up to date, so that head contains `main`'s tip and is
  the tree the squash merge produces; the push run on `main` runs only the static gate (#357), and
  a red run there opens a `main-red` issue; a conflict or an edit within 3 lines of a hunk still
  asks for a re-review. A bypass merge does not enforce "up to date": after one the owner runs
  `gh workflow run gate --ref main`, the tests and workflow lint on the merged tree.
  `sourceHash` (the whole tree) is still written by the product and format-checked by both
  readers, but compared by no check; `packages/core/src/evidence.ts` requires it and accepts an
  optional `changeHash`. **What no key covers (#869):** the product's change key and `sourceHash`
  leave out every path under `.aletha/evidence/` and under `.delos/receipts/` (`isKeyed` in
  `packages/core/src/evidence.ts`): a Delos receipt (#585) is committed after the run it records
  and is bound to the change key, so counting it would make every receipt stale. Delos keys its
  own source state over the same two prefixes (AlxBiermann/delos#114); the rest of `.delos/`, its
  keys among it, still counts. Stage 0's change key (`keyedFiles` in `tools/lib/source-hash.mjs`)
  leaves out the same two prefixes (#871), pinned by the parity test `change-key.test.ts`.
  Because no key covers them, both roots hold only what their writers put there (#915): directly
  under `.aletha/evidence/` only ticket folders `<N>/` (real directories), under
  `.delos/receipts/` only regular files `<N>.json` and `<N>.bundle.json`. Every product reader of
  a bundle (`readBundle`, so `evidence run`, `rerun`, `check`, `summary`) refuses any other entry,
  a dotfile such as `.DS_Store`, a symlink or a directory with a receipt name included, one line
  each ending in `. Fix: remove it: rm <path>` (`unkeyedRootIssues` in
  `packages/core/src/evidence.ts`): a file there could otherwise change after review and proofs
  without staling them. Stage 0's `readBundle` (`tools/lib/evidence-bundle.mjs`, so
  `node tools/evidence.mjs` and `node tools/ticket.mjs coverage`) refuses the same entries with
  the same lines, also when `evidence.json` is missing (#955), and `recordedKeys`
  (`tools/review.mjs`, the keys `ship` checks a merge of `main` against) throws on them instead of
  dropping the runs' keys. The gate's `evidence` row runs the vendored CLI (`tools/vendor/aletha.mjs`)
  and refuses them once the CLI is promoted after #915. `tools/` cannot import `packages/`, so
  `packages/cli/src/evidence/unkeyed-roots.test.ts` pins both readers' lines to each other.
  **The product's key (#192):** `aletha evidence run` and `rerun` write the
  change key as `changeHash`, byte for byte the string Stage 0's `changeKey` computes on the same
  checkout (outside `.delos/receipts/`): the hashing is pure in `packages/core/src/change-key.ts`
  (sha256 handed in), the git
  calls with the same pinned options in `packages/cli/src/evidence/change-key.ts`, and since
  `tools/` cannot import `packages/` the two implementations are pinned to each other by the
  cases in `packages/cli/src/evidence/change-key.test.ts`, which build small git histories and
  assert both strings and the current or stale verdict after each merge of `main` (Stage 0's
  trial merge included). `aletha evidence rerun --check` judges a run stale when its
  `changeHash` is missing or not the change key now; neither the product nor Stage 0 computes
  any other key (#269), so a record that still holds the content key of #155 is stale in both.
  **The command hands over (#402).** `tools/evidence.mjs` stays the command agents, `ship` and
  CI type. Its own rules run first: the argument parsing with the repeated-flag usage error, the
  proof-command rule and the `--expect-output` warning on `run`, the stored-run refusal on
  `rerun`, the missing-record refusal on `rerun` and `summary`. Then `run`, `rerun` (with
  `--refresh`) and `summary` are the product's, run from the checkout's own
  `tools/vendor/aletha.mjs` (`runBundle`), stdout, stderr and exit code passed through;
  `rerun --check` is Stage 0's own. Measured on 2026-12-02, both wrote the same record bytes and
  printed the same lines for the same proofs. The hand-over (`tools/lib/evidence-handover.mjs`)
  fails closed: a missing bundle, an exit code other than 0 and 1, exit 1 with nothing on stdout
  (a crash), or an outcome the record does not hold (read back with Stage 0's reader: after
  `run`, the run under its id with the given claim, command and expectations, its transcript
  written anew, keyed to the change key now, its verdict the exit code's; after `rerun`, every
  stored run still there, each it answers for keyed to the change key now and a failing one
  exactly on exit 1; after `summary`, a row per run) is exit 1 ending in
  `restore it: git checkout origin/main -- tools/vendor/aletha.mjs`; the product's own refusal
  (exit 1, stderr starting `evidence <sub>: `, also after lines on stdout) passes as it is. The
  product's `rerun` keeps a run byte-identical while its `changeHash` is the change key now, its
  exit code and its `--expect-output` verdict match, and rewrites a run without `changeHash` or
  with another key once (`rewriteReason` in `packages/cli/src/evidence/rewrite.ts`, #399),
  printing `(transcript kept)` or `(transcript rewritten: <reason>)`; the cases in
  `packages/cli/src/evidence/rerun-cases.test.ts` run `tools/evidence.mjs rerun` and the
  product's on the same records and compare lines, exit codes and the files they write.
  **Transition (#263, ended by #269):** until #269 a recorded key was also current when it equalled
  the content key of #155 (path and blob id of every file the branch changes), and new records got
  the change key only once origin/main had `tools/lib/change-key.mjs`, so #263's own PR met the
  judge it replaced. #269 dropped the content key once no open PR held a record with it: such a
  record is now stale like any other key, `rerun` rewrites its runs and its review needs one
  re-review round. The field and its format stay, so every committed record still parses in both
  readers, and records of merged tickets are never judged again.
  **Transition (#155):** a PR is judged by the base's tools, so the PR that introduced
  `changeHash` was judged by `sourceHash` and refreshed its evidence (`rerun --refresh`) right
  before its last `ship`; merged tickets' bundles are never judged again (the check reads only the
  bundle of the branch's issue). A branch started earlier fails the `evidence` check, locally and
  in CI once its next push is judged by the new tools, until its next `ship`, which merges `main`
  and rewrites every run without `changeHash`. Every proof command, local or
  in CI, runs in one normalised environment (the product's `proofEnv` in
  `packages/cli/src/evidence/proof.ts`, and for `rerun --check` the one in `tools/evidence.mjs`,
  both pinned to `fixtures/evidence/proof-env-cases.json`):
  the caller's environment plus `NO_COLOR=1`, `FORCE_COLOR=0`, `CI=1`, `ALETHA_EVIDENCE_RUN=1`,
  `ALETHA_APP_CONFIG=/dev/null/aletha-agent-app.json` (a path that cannot exist, so no proof
  mints an App token, not even from the default config under `HOME`) and
  `GH_CONFIG_DIR=/dev/null/aletha-gh-config` (`gh` finds no config and no stored login there and
  refuses to start), minus the credentials the agent-session launcher withholds (#414): every
  name matching `TOKEN_VAR` (`/^(GH|GITHUB)_\w*TOKEN$/`, `tools/identity/session-check.mjs`),
  `GIT_CONFIG_PARAMETERS` and `SSH_AUTH_SOCK`; the CI checkout
  keeps no credentials (`persist-credentials: false`) and the re-run step gets no token. A run
  passes when its exit code matches and, if it has `expectOutput`, the regex matches its transcript
  without ANSI codes. `evidence.mjs run` takes `--expect-exit` and `--expect-output` at most once
  each and refuses a repeat with a usage error (#91): several output patterns are joined into one
  regex with `[\s\S]*`. The bundle layout and its validation live only in
  `tools/lib/evidence-bundle.mjs`; the evidence tool (also to check what the product wrote), the
  gate row `proof-rules` and `ticket.mjs coverage` all read bundles through it. `GITHUB_HEAD_REF` names the
  branch only when `GITHUB_ACTIONS=true`.
- **Concurrent runs (#542).** Two `run` calls on the same ticket may overlap: each proof runs
  without a lock, and every write of the bundle (`run`, `rerun`, `artifacts`, all the product's
  since #402) happens under the exclusive lock `.aletha/.cache/evidence/<N>/lock`
  (`packages/cli/src/evidence/lock.ts`); `tools/evidence.mjs` takes the same lock to read
  (`tools/lib/evidence-write.mjs`, kept in step by one case table). The lock is a file holding
  the writer's pid, taken by `link` (exclusive),
  removed in `finally`. Under it a writer re-reads the bundle, upserts its own runs by id (`rerun`
  only the runs it rewrote, so a `run` that landed while its proofs ran stays; a rewrite of a run
  that another `run` replaced meanwhile is dropped with the line
  `<id>: rewrite dropped; a run of <id> was captured while rerun ran, and it stays`), writes the
  transcripts and renames a temp file from the same cache folder over `evidence.json`; readers see
  the old or the new bundle whole. The early read before a proof takes the lock too. A lock whose
  pid is alive is polled for up to 10 s, then refused naming it and the pid (with `rm <lock>` for
  a pid that is no evidence run); a lock whose pid is dead, or without a pid, is refused at once
  with `rm <lock>` as the fix, unless it changed while the pid was checked (its holder removed it
  and ended): no takeover, since two processes taking over the same stale lock could each remove
  the other's new one. A stale lock or
  a stray transcript (a kill between a new id's transcript and the rename) needs a kill inside a
  window of milliseconds; both are named by the next command and removed by hand.
- **Artifact paths (#239, #773, V-5).** `aletha evidence artifacts` stores a printed path only
  repo-relative and normalised (`plannedArtifacts` in `packages/core/src/evidence-artifacts.ts`);
  it refuses, before it looks at the file, an absolute path, a `..` segment, a path that is no
  POSIX path (backslash, control character, blank segment) and a path inside `.aletha/evidence/`
  after normalising (`./.aletha//evidence/1/a.png` included), compared in lowercase since the file
  system may ignore case: the bundle folder holds only the record and its transcripts, and media
  there would sit next to the transcripts they are judged by. Its fix names
  `.aletha/.cache/drive/`, where `aletha drive web` writes by default. A path that only reaches
  the folder through `..` is refused for its `..` segment, which is checked first. A path that
  reaches it through a symlinked directory (`media/ev` → `../.aletha/evidence/2`, or a link to
  `.aletha`) is refused once the file is found: the file system half (`fileState` in
  `packages/cli/src/evidence/artifacts.ts`) reports a regular file whose real path, relative to the
  repository's, lies in the folder as the state `evidence`, which `fileRefusal` and
  `chapterFileRefusal` refuse with the same fix and `evidence page` refuses at build time too.
- **Local mode (#925, [local-mode.md](local-mode.md)).** `aletha evidence run|check|rerun|summary|artifacts|page`
  keep their files under the state root (`stateRoot` of `packages/cli/src/local`, through
  `ticketBranch` in `packages/cli/src/evidence/repo.ts`): the bundle, its transcripts and
  `usage.jsonl`, the lock and the page lie at the same relative paths in the local folder when it
  is the state root, and `evidence.json` keeps its `transcript` values (`.aletha/evidence/<N>/P1.txt`).
  The branch, the branch prefix (the state root's policy, under the gate the judge's), the change
  key (the work tree against the policy's `base`) and a proof's working directory are the work
  tree's. A stored artifact path that starts with `.aletha/` is looked up in the state root, any
  other in the work tree (`rootOf` in `packages/cli/src/evidence/artifacts.ts`), so the media
  `aletha drive web` writes to the local folder register and embed. Messages that name a file
  there (the missing record, a transcript, the page, the lock, an invalid bundle's folder) show
  its absolute path. Under a local gate the built-in `aletha/evidence` runs in the work tree with
  the local folder as judge and judges the local folder's bundle. A work tree that holds
  `.aletha/policy.json` is its own state root: nothing changes there.
- **Evidence page in CI (#241, V-5).** After the evidence re-run, whose proofs wrote their media
  again at the registered paths, `gate-exec`'s step `Evidence page` runs
  `node packages/cli/src/bin.ts evidence page` (#240) wherever the job runs (pull requests and
  dispatched runs, never a push to `main`) and fails closed: it passes on exactly three outcomes,
  exit 0 with `page: <path>` under `.aletha/.cache/evidence/<N>/`, exit 0 with `page: none (…)`
  (no proof registered media, the common case), and the not-on-a-ticket-branch refusal (a PR from
  another branch, or a dispatch on `main`, which the re-run passes the same way). Any other output
  fails `gate-exec`, so the caps of the two earlier slices hold through the product command's own
  refusal: 25 MiB per registered file (`aletha evidence artifacts`, #239, checked again at build
  time) and 50 MiB of embedded files per page (#240), counted before base64. Only when a path was
  printed, `actions/upload-artifact` (v7, pinned) uploads that one HTML file unzipped
  (`archive: false`, so the artifact is named after the file), kept 30 days, with
  `include-hidden-files` (the path lies under `.aletha/.cache/`) and `overwrite` (a re-run
  attempt replaces its first attempt's page); a failed upload turns `gate-exec` red. A dispatched
  run of a ticket branch keeps the page in that run's artifacts. The job's output `page-url` is
  the upload's `artifact-url`, empty without a page. The job keeps `contents: read` and no token
  reaches a `run:` step: the upload authenticates with the runner's runtime token
  (`ACTIONS_RUNTIME_TOKEN`), which the runner gives to actions only, and an upload from a private
  repository needs no other permission
  ([actions/upload-artifact#197](https://github.com/actions/upload-artifact/issues/197#issuecomment-3154708082)).
  **Still exposed:** a proof process left running after the re-run could read that token from the
  upload action's process and add or overwrite artifacts and cache entries of this run. That is
  the exposure `setup-node`'s cache save after the proofs already has, and the page is PR-produced
  evidence anyway, trusted by nobody. **The PR comment.** On a pull request of this repository the
  job `evidence-link` (permissions and trust in [Which event runs which job](security-checks.md))
  keeps one comment of `github-actions[bot]` that starts with the marker
  `<!-- aletha:evidence-page -->` and links the artifact with the head's short SHA and the
  retention; it is found by marker and author and updated in place on every run, created only
  when there is a page, so a PR without media never gets one; with no page an existing comment
  is edited to say that `gate-exec` uploaded none for that head. A comment, not the PR body:
  `gate.yml` runs on `edited`, so a body edit would restart `gate` and `gate-exec`, whose new
  artifact would need another edit. **Clicks:** GitHub serves an unzipped artifact itself
  ([changelog 2026-02-26](https://github.blog/changelog/2026-02-26-github-actions-now-supports-uploading-and-downloading-non-zipped-artifacts)),
  so the comment's link should open the page and the browser's player plays the video (two
  clicks); not yet measured: no PR with media has run in CI since #241 (Actions ran no job from
  2026-11-23 to 2026-12-01, [Actions out of minutes](actions-out-of-minutes.md)). The owner records the count
  here on the first one.
- **Frozen proof criteria.** The agent that must meet the criteria may not change them silently.
  `ticket.mjs start` writes `.aletha/evidence/<N>/criteria.json` (`schema`, `issue`, `criteria`:
  the `## Proof criteria` section with LF endings, trailing spaces trimmed and boxes unticked;
  `hash`: its sha256; `frozenAt`; `changes`) and commits it; it never overwrites one. `coverage`
  (local, in `ship`, and in `gate` with the base's tools) refuses unless the live issue hashes to
  `hash` or to the last change; `ship --criteria-changed "<reason>"` appends
  `{ at, hash, reason }`, and the PR body's `## Proof criteria` section shows the frozen hash, each
  reason, and the lines removed and added since the freeze. The gate's `evidence` check validates
  the file. **Limit:** the agent can still rewrite the file by hand in a commit; the aim is that
  a change is visible in the PR, not that it is impossible. A branch without the file fails
  `coverage`, which names `start` to freeze it.
- **Evidence audit inputs (#1109, H-3, K-3).** `prepareEvidenceAudit({ cwd, env, issue?,
authorizeHosted?, extraScan? })` (`packages/cli/src/evidence/audit-source.ts`, exported by
  `@aletha/cli`) prepares the questions of #1108 for a ticket's committed proof runs and sends
  nothing: only `aletha evidence audit` (below) sends what it released, and it registers no
  command, runs no proof, fetches nothing and imports no provider. It returns the questions with
  local metadata that never enters a request (`issue`, `commit`, the proof ids, `digest`: sha256
  over the exact bytes of `evidence.json` and each transcript with path and size, and
  `destination`), or `{ skipped }`
  with a fixed reason that never quotes an input or an error. **Trust.** Only the policy
  committed at the ref `refs/remotes/origin/main` itself counts (as in #875; never a tag or branch
  of that name, `show-ref --verify`), never the branch's: it must parse,
  cover `.aletha/policy.json` by `protectedPaths` and name a `decisionModel`, the only
  destination; a branch that adds or swaps one changes nothing. The local tracker (task storage
  in the repository), a proof run (`ALETHA_EVIDENCE_RUN`), the gate (`ALETHA_GATE_JUDGE`,
  `ALETHA_GATE_ROOT`) and CI (`CI` other than `0` or `false`, `GITHUB_ACTIONS`) skip. A hosted
  provider (`typesafe`) needs `authorizeHosted: true` from the caller for this call; a loopback
  `local` provider, which has nothing to do with local mode, does not. No access lookup or
  credential is read. **One commit.** `HEAD` is resolved once, to its branch and that branch ref's
  commit; the issue comes from the caller (a positive safe decimal) or the base policy's
  `branchPrefix`. Every input is read as git objects
  of that commit (`audit-git.ts`): trees listed by object id, each folder on the way a real tree,
  each blob a regular file sized by its tree entry before one `git cat-file --batch` reads it, so
  the work tree, the index, a dirty substitute, a symlink and a later commit never count. Git runs
  with `PATH` and temp variables only, no system or global config, `--no-replace-objects`,
  `GIT_NO_LAZY_FETCH` and `GIT_ALLOW_PROTOCOL` empty (no transport at all, so a partial clone's
  missing object stays missing on any git version) and `-c safe.bareRepository=explicit` (a bare
  repository committed inside the work tree is never found as the repository; on any git version,
  a repository whose git folder and work tree nest other than as `<top>/.git`, or one found from
  a `cwd` outside the work tree it reports, skips). Tree names that
  are not valid UTF-8 are unsafe. The current root and folder rules apply (`unkeyedRootIssues`,
  `parseEvidenceBundle`); `review.json`, summaries, usage, rounds, receipts and media are never
  read. Caps: 1 MiB for the base policy, the record and each transcript, 16 MiB together. A
  missing or oversize input, a symlink or other non-file at any level, a missing blob, invalid
  UTF-8, a NUL byte or a refused bundle skips the whole result. **Scan before release.** The
  record and transcript bytes are scanned whole as they were read, then the decoded claims and
  commands, the control-stripped transcripts, each request's decoded state fields, its `state`
  and the encoded request, with Stage 0's secret families and its latin1 and NUL handling
  (`audit-scan.ts`, a copy kept equal by `audit-scan.test.ts` against `findSecretsInBytes`). Any
  finding, or a scan that throws, releases nothing, also when only the last run is bad;
  `extraScan` adds a scan and cannot replace this one. **Patterns.** A stored `expectOutput` is
  refused before any search when it is longer than 1024 characters, does not compile or holds a
  backreference; a search runs in its own V8 context for at most 100 ms over at most 1 MiB, and a
  search that does not finish skips the result. **Limits.** A pattern scan finds known token
  shapes only: a clean scan is no permission to disclose a transcript and no proof that it holds
  no secret. The digest binds a later use to the bytes, not to anyone's approval.
- **Evidence audit (#1110, H-3, K-3).** `aletha evidence audit [<issue>]
[--allow-hosted-transcripts]` (`packages/cli/src/evidence/audit.ts`) asks, advice only, whether
  each committed transcript demonstrates its claim. **Invocation.** Only an explicit call: no
  gate row, hook, workflow, `ship`, proof or other command asks, and the inputs above skip in a
  proof run, the gate, CI and local task mode. The advisor is #228's `decide`, injected where
  `program.ts` composes the commands; `evidence/index.ts`, which the gate imports, gets it as an
  argument, so `gate:boundaries` keeps decision code out of the gate's, ratchet's and map's
  reach. The preparation hands the checked base policy to the action internally
  (`prepareTrustedEvidenceAudit`), so nothing is read again between release and dispatch; the
  policy is never printed, sent or returned. **Consent.** The opt-in is the base policy's
  `decisionModel`. A hosted provider receives the three data fields of each question (the claim,
  the command and the transcript excerpt of #1108) only when the caller passes
  `--allow-hosted-transcripts` on that call; configuration, credentials, the record or automation
  never imply it. A loopback `local` provider needs no flag. **Dispatch.** One request per proof,
  sequentially in numeric id order, each with `decide`'s deadline; a stored command never runs.
  Each answer is read back to the proof its request was about (#1108's `readEvidenceSupport`); a
  timeout, an HTTP error, a malformed reply or a wrong answer name skips that proof only, never a
  default score. `not configured`, `no access` and `invalid policy` from `decide` skip the whole
  audit before any request leaves. **Output.** Exit 0 for every outcome; one stdout line per proof,
  `<P-id> supported|unsure|not shown p=<p>` (classified on the full probability, shown to two
  places) or `<P-id> skipped: <reason>`, or one `skipped: <reason>` when nothing is asked; on
  stderr one `decision:` line per score with the answering model, `[redacted]` unless a plain ID
  that repeats nothing sent. No reply, error text, state or key is printed. `auditEvidence` of
  `@aletha/cli` returns the same results with unrounded probabilities, tied to the commit and
  digest, and one entry per answered call (an `unsure` too) with the answering model and its
  input tokens, for #1102: no ledger, no price. A score changes no record, check, review, merge
  decision, level or protection. **Limits.** The scan finds known token shapes only, so a clean
  scan is no permission to disclose; the excerpt may leave out the lines that matter; a model's
  number is advice for ordering and review, never evidence of success (#232). The scan and the
  request are built by the CLI that runs: run a trusted, installed `aletha`, since a branch's own
  build decides what it scans and sends. This repository is opted out (no `decisionModel`).
- **Evidence audit offline evaluation (#1111, K-3).** `fixtures/evidence/audit-eval.json` names
  seven merged proof runs of this repository by `<issue>/<P-id>` (#921, #922, #926, #930, #932
  and two of #941: refusals, an acceptance and a 131-line drive, with distinct, specific claims;
  no gate run, no transcript with a home path), the sha256 of each record and transcript, seven
  pairs and a replay; it holds no transcript. `packages/cli/src/evidence/audit-eval.test.ts`
  reads the files by path from the checkout (no history, branch, session or the PR under test),
  checks digests, the record by `parseEvidenceBundle`, the proof id and its transcript binding,
  and commits their exact bytes to a scratch repository whose base policy opts in to a loopback
  model, so `prepareEvidenceAudit` (#1109: consent, scans, #1108's projection) releases each
  **original** request. The **swapped** arm keeps a pair's claim and command and takes the
  transcript of a proof of another issue in memory, through the same projection, bounded matcher
  and secret scan; the in-memory projection of every original must equal the released one. The
  drive's transcript is excerpted as original and as donor (the lines the asked claim's
  expected-output pattern matches, if any, and the last 40), so the matcher runs on both arms.
  The originals are asked through #1110's `auditEvidence` on that commit, which asks a record's
  runs in id order and reads each answer back to its proof; its advisor forwards only the
  evaluated requests to #228's `decide`, and an original answered as not evaluated refuses. A swap
  has no committed record: it gets the same advisor and `readEvidenceSupport`. Each request
  reaches an in-memory transport once; the replay answers by the sha256 of the exact request,
  never by pair, arm or label. Missing source, digest mismatch, unknown proof id, self-swap, a
  donor of the same issue, duplicate case, equal projected texts and an unmatched or unused
  replay key each refuse before any request; an unavailable answer stays unavailable, never a
  success or a zero. **Result** (synthetic, a pipeline check):

  | arm                       | supported | unsure | not shown | unavailable |
  | ------------------------- | --------- | ------ | --------- | ----------- |
  | original (proxy positive) | 4         | 1      | 1         | 1           |
  | swapped (proxy negative)  | 1         | 1      | 5         | 0           |

  False support on swapped 1 of 7, misses on original 1 of 7, unsure 2 of 14, unavailable 1 of
  14; 6 pairs scored on both arms, the original above its swap in 5. These numbers are the
  replay's hand-written controls (a false support, a miss, an abstention at 0.5 and an HTTP 503)
  passed through the real pipeline, twice, with fetch and TCP trapped and no key: they show the
  pairing, binding and counting work. **Not measured:** model accuracy. No provider was asked
  and no independently recorded, approved answers exist; an original pairing is a proxy
  positive, not ground truth, and seven pairs could not bound a rate anyway. A real measurement
  needs answers recorded from a provider under the consent above, on transcripts cleared for
  disclosure.
