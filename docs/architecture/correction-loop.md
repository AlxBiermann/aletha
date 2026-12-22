# Correction loop

The loop (PRD L-1, L-2) turns signals into enforced structure in four steps, all on the one queue
`.aletha/corrections.jsonl` with its one dedupe rule (an exact `source`):

1. **Signal.** `aletha correct collect --since <date>` reads `main` for revert commits and added
   workaround comments (#10), and for the review records each commit added (#293): every
   `blocker` or `major` finding of a `.aletha/evidence/<N>/review.json`, whatever its resolution,
   is one entry dated with that commit's committer date, `source`
   `<blob URL of the record at that commit>#finding-<i>` (`<sha>:<path>#finding-<i>` without a
   GitHub `origin`), note `review finding: <severity>, <fixed|ticket|wontfix> on #<N> at <file>[:<line>]: <summary>`
   on one line, clipped and cut like a workaround remark. The record is read at the commit that
   added it and never again, so a later edit of the record adds nothing; a record that does not
   parse with `core/src/review.ts` is skipped with a `skipped <path> at <sha7>: <problem>` line.
   `minor` and `nit` findings are left out. The workaround-comment scan skips `.aletha/evidence/`,
   whose transcripts and review summaries quote code. History is read under every root of
   `EVIDENCE_ROOTS` (`core/src/evidence.ts`): review records count and comments are skipped under
   each, a record moved from one root to another pairs as a rename and is not new, and a finding's
   `source` keeps the path its commit used while the queue's duplicate check and `occurrenceOf`
   read it with the current root, so a finding queued before a move is not queued again after it.
   GitHub signals exist only in the API:
   `aletha correct fetch` copies them into a snapshot first (see [GitHub review signals](correction-github.md)),
   and `collect --github <snapshot>` (#298) reads them from it offline (see [Collecting the
   snapshot](correction-github.md)). A human or agent records a correction directly with `aletha correct add`.
2. **`unclassified` entry.** Every collected signal enters the queue with the class
   `unclassified` (#289). The class says nothing about where it came from: the note starts with
   the kind (`revert: `, `workaround comment: `, `review finding: `, and from a snapshot
   `closed agent PR: `, `changes requested: `, `review comment: `; the prefixes are
   `SIGNAL_PREFIXES` in `core/src/correction-collect.ts` and `GITHUB_SIGNAL_PREFIXES` in
   `core/src/correction-github.ts`). No key is added, so `gate:corrections` and the product
   parser accept the lines unchanged.
3. **Class.** The `correct` skill or a human triages each `unclassified` line
   (`.agents/skills/correct/references/triage.md`): an existing class for the same kind of
   mistake, a new kebab-case class, or `dismissed` (not a correction). The line stays in the queue
   either way, so the next `collect` skips its `source` and a dismissed signal stays dismissed.
   Where the repository configures a decision model, `aletha correct suggest` offers an existing
   class as advice (see "Class advice" below); the choice stays with whoever triages.
4. **Proposal.** `aletha correct report` prints `<class> <count>` for every class with at least
   two distinct occurrences and no `rule`, then `triage: <n> entries are unclassified; …` while
   any wait. The `correct` skill forms the class, chooses the level and writes the check into a
   proposal file (`.agents/skills/correct/references/proposals.md`);
   `aletha correct propose <file>` validates it (L-2, #299) and proves the check: it fails at the
   cited past mistake and passes on the working tree (#301). A valid proposal becomes a correction
   ticket.

**The skill in a user's repository (#1205).** `aletha init`, `init --local` and `aletha update`
install a skill `correct` next to the generator, from
`packages/cli/src/verify-skill/template/correct/`. It is this repository's skill without what only
exists here: every command is the CLI's, and a proposal becomes a ticket in the user's own tracker.
The files are templated ones: `.aletha/installed.json` records them, `update` replaces them while
nobody changed them and shows the difference otherwise. A folder `correct` that is the
repository's own skill is kept whole, and `update` adds nothing to it.

**The reminder (#1206, J3).** With `"stop": { "reflect": { "afterMinutes": <n> } }` in the gate
config (whole minutes from 1; `aletha init` writes 60) `aletha hook stop` answers the first green
stop of a session of that age with one follow-up: look back as the `correct` skill says, record what
was corrected twice, and record nothing when nothing was. The next stop is let through.

- **Once per session.** The marker is a file beside the session's start record,
  `.aletha/.cache/sessions/<sha256 of the id>.reflect`. The loop guard's `stop-state.json` is one
  file per work tree that every session's stop overwrites, so a marker in it would be lost and the
  session asked again. When the marker cannot be written the session is not asked.
- **It never touches the verdict.** Only a stop the gate judged green is asked. The loop guard and
  the rounds file see that stop as green, and the stop after it as a fresh one, so a gate that turns
  red then has all its rounds.
- **Which sessions.** The age is the time since `aletha hook start` recorded the session, which
  exists for Claude Code and omp; a session without a record (Cursor, Codex, local mode) is never
  asked.
- **The cost.** One more turn per long session. A new queue entry changes the branch, so its proofs
  need `aletha evidence rerun`; the reminder says so.

**Checking the queue.** `aletha correct check [--file <path>]` (#388) is the product twin of
Stage 0's former `gate:corrections`: the parser of `core/src/correction.ts` with Stage 0's output,
one `<file>:<line>: "<key>" <message>` line per problem in file order and exit 1, else
`corrections ok: <n> line(s)` and exit 0. A missing queue is red with Stage 0's
`<file> is missing; create it empty`, an empty one green with `0 line(s)`; it never writes. Its
default queue is the one under the state root of the git repository (below), outside a repository
the one in the working directory: a judged tree need not be a repository, and Stage 0 needed no git
either.
`fixtures/corrections/cases.json` holds every refusal Stage 0's check had, the missing file
included, and `cli/src/correct/check.test.ts` requires each of them, in Stage 0's words, from the
command. Since #593 the `corrections` row of `.aletha/gate.json` is the built-in
`aletha/corrections` (#390), which runs the command, and Stage 0's check is gone.

**Class advice (#1105).** `aletha correct suggest --note "<one sentence>" [--file <path>]` asks
the optional decision model ([principles.md](principles.md), `decisionModel` in
[init-policy.md](init-policy.md)) which existing class a new mistake belongs to. It asks only when someone runs it; besides it only
`correct transcript` asks for a class ("Transcript screening" below), and no other `correct`
command, hook, skill or gate does (`aletha decide doctor` sends its fixed probe
and nothing of the queue), and `correct fetch` stays the only one that calls GitHub. It reads
the queue without changing it or the evidence bundle; `correct add` still takes the `--class`
its caller chooses.

- **Opt-in.** The policy is found as `decide doctor` finds it: the work tree's
  `.aletha/policy.json` when one is there, else the one in the repository's local folder. An
  unusable policy is refused (`correct suggest: invalid policy; nothing sent` and the
  `policy check` to run), never passed over for the next location. No policy or no
  `decisionModel` prints `skipped: not configured` and exits 0 before the queue is read.
  `--file` selects a queue, never a policy.
- **Queue.** The one `report` reads: under the state root, or `--file` relative to the working
  directory. A missing or empty queue, or one that holds only `unclassified`, `dismissed` and the
  old signal classes, prints `no class fits` without a request. An unreadable or invalid queue
  exits 1 with `correct suggest: <file> is unreadable or invalid; nothing sent` and names
  `aletha correct check` for the lines: the JSON parser's message quotes the line it could not
  read, so the detail stays with `check`. A blank `--note` exits 1 too, and so does a note that
  is not quoted as one argument, with the count of the extra arguments and not their words.
  Commander reads a word that looks like an option before the command runs: an unknown one (`-x`,
  `--force`) is refused and named, and `-h`, `--file` or `--note` is taken as that option.
- **What is sent.** One batch (`buildCorrectionSuggestion` in `core/src/correction-suggest.ts`):
  the note, and for each shortlisted class (`correctionShortlist`: every reusable class, or the
  255 that share most words with the note) its name with its notes, as the options of two Choices
  in opposite orders and of their two companion questions. A hosted provider (`typesafe`)
  receives exactly this text; a `local` provider keeps it on loopback. Nothing else leaves the
  command: no source, date, rule or other key of a queue line, no row outside the shortlist, no
  path, no file content. Sources are not fetched.
- **One line.** Exit 0 and exactly one line on stdout: `<class> p=<p>` when both orders select
  the same class, each with a companion that reads yes and a probability of at least 0.7
  (`readCorrectionSuggestion`), `<p>` being the lower of the two probabilities as the model
  reported it; `no class fits` when the model answered and a companion, a probability or the two
  orders do not agree; `skipped: <reason>` when there is no usable answer (`no access` without
  `TYPESAFE_API_KEY`, `timeout`, `network error`, `HTTP <status>`, `invalid JSON`,
  `invalid response` for a reply that does not match the batch). A skip is never a partial
  suggestion, and after any of the three lines the `correct` skill or a human classifies as
  before.
- **Decisions.** Under a printed class, stderr holds one line per answer it rests on:
  `decision: <question> = <value> (model: <answering model>)` for `forward`, `forwardFits`,
  `reverse` and `reverseFits`. An abstention prints none: every option in it is a recommendation
  the command rejects. The answering model is the only free text of a reply, so it is shown only
  as a plain model ID (letters, digits, `-`, `_`, a dot before version digits, at most 128
  characters) that repeats nothing the command sent, else as `[redacted]`. The note, the queue's
  notes, a raw error, an endpoint, a credential or a payload is never printed.
- **Usage (#1138).** The [bound invocation](usage.md#explicit-cli-callers-1133) privately stages
  one call per POST for the checked-out work ticket, never for a ticket named in the note or
  selected by `--file`. The four questions travel together: agreement, disagreement and veto each
  count once, with the answering model and its reported input and output tokens. A dispatch without
  reliable usage counts as unknown, not zero. Nothing is staged before dispatch or off a ticket
  branch. A staging failure adds only `correct suggest: usage not staged` on stderr, without a
  retry or a change to the advice. Only `aletha usage record` imports these calls.
- **Limits.** It is advice: text in a note can argue for its own class, and a Choice leans
  toward its first option, which is why both orders must agree. Only classes the queue already
  has can be suggested, so `no class fits` is the expected line for a new kind of mistake. The
  thresholds are the shared defaults of `core/src/decision.ts` and are not tuned here.

**Screening evaluation (#1132).** Before any screening cutoff is chosen (#230), an offline
replay measures what the screening request of #1131 would do with fixed answers. It is a test,
`cli/src/correct/screen-replay.test.ts`, never a command, hook or gate row, and it selects and
enables nothing: no accuracy is required of it.

- **Corpus.** `fixtures/corrections/screening/labels.json` freezes, at one revision of `main`,
  whole groups as they would be collected: the untagged added comment lines of 12 commits of this
  repository (8 commits drawn by a hash order among those with 2 to 6 such lines, 4 more
  enriched for words such as `until #<n>` or `workaround`), the committed review findings of 6
  merged pull requests (a record quoting the repository's former name is skipped, since
  `tools/former-name.test.mjs` refuses it outside evidence records), and 4 hand-written synthetic
  groups. Each item keeps only its authorized text (and a synthetic review start its hunk), its
  local source form and a label given by hand from the text alone before any answer existed:
  `correction`, `not-correction` or `ambiguous`, never derived from a tag, a severity, a
  resolution, an answer or the queue.
  Within each family and stratum a fixed hash order holds out every third group, whole. The file
  records revision, sampling rules, split rule, labelling rule, a digest of the groups without
  labels (all a request is built from) and one of the labels, so a label can change without
  changing a request.
- **Strata.** The inventory at implementation found 486 merged pull requests with 0 review
  thread starts on GitHub (as at grooming: 0 of 461), 463 committed review records, and 22,245
  untagged comment lines in 442 of 488 commits. So the review family has no true stratum: the
  findings of agent reviewers are kept apart as proxies, with no attached hunk, and are never
  asked, since the production request needs a hunk; they count as unavailable. Synthetic groups
  exercise the review path and the controls, and are counted apart.
- **Replay.** `buildScreeningBatches` builds one batch per asked group from an empty queue, and
  the real `decide` sends it through an injected transport that answers with the recording
  bound to that group, its question names, the SHA-256 of the exact body and the answering
  model; answers are matched by question name (`parseDecisionResponse`). Nothing leaves the
  process. A changed projection, a duplicate id, a commit or pull request split over groups or
  under another name, a missing, extra, swapped or stale recording, a reply of another model, a
  status the client retries, a missing question or a wrong answer type is refused before anything
  is asked, without a partial score. A body that changes at send time, or a skip of a batch whose
  recording answers it, ends the replay rather than counting as unavailable; nothing is fetched in
  a recording's place. Only the synthetic groups also go once through the real `local` adapter
  to a stub on an ephemeral numeric loopback port, which sees exactly their keyless requests and
  is closed afterwards.
- **Denominators.** Per family, stratum, split and trial band of `readNoul` (`0.30-0.70`,
  `0.10-0.90`, `0.05-0.95`), the replay counts items, labels, `yes`, `unsure`, `no`,
  `unavailable`, false positives (a non-correction answered yes) and `clear-no misses` (a
  labelled correction answered no, which would drop a review start or leave out a line: target
  zero), or `not measured` for misses in a row where no labelled correction was answered. Apart
  from those, a lines row counts `positives not added` (every labelled correction not answered
  yes, unsure and unavailable included) and a reviews row `retained` and `excluded`. It prints
  counts only: no text, path, commit, pull request or id.
- **Results.** The only recordings are synthetic: a keyword rule over each item's own text,
  marked `origin: "synthetic"`, which never measures a provider. The replay prints
  `screening replay: reviews=0 lines=62 proxies=17 synthetic=8 groups dev=14 held-out=8`, and
  for every family, split and band `measured clear-no misses …: not measured`. Of the 62 real
  lines, 1 is a labelled correction, 55 are not and 6 are ambiguous; the 4 held-out commits hold
  no correction, so their rows print `clear-no misses=not measured`. Of the 17 proxies, 14 are
  corrections, 2 are not, 1 is ambiguous.
- **Limits.** Misses count as measured only for a recordings file with `origin: "recorded"` and
  an `approval`, and only per family and split with at least one answered labelled correction in
  its true stratum; zero positives, proxies only or synthetic data only give `not measured`, never
  zero. One positive line cannot support a cutoff, the enriched commits do not show the
  repository's rates, and one labeller (the implementing agent) labelled each item once. The
  threshold ticket still needs qualifying recordings before any band is used.

**Screening bands (#1134).** `readScreeningBatch` (`core/src/correction-screen-result.ts`) is
the only reader of screening answers. It may do two things: leave out a review start answered
strictly below `noBelow` (a clear no), and propose the row of an untagged comment answered
strictly above `yesAbove` (a clear yes). Unsure, a probability on a cutoff, a skip, a missing,
extra or differently typed answer and another answering model change nothing for the whole batch;
sources and rows are the batch's own, never the reply's.

- **Not calibrated.** The shipped state is `SCREENING_CALIBRATION = { calibrated: false }`: no
  answer omits or adds anything, however sure it is. The evaluation above gives no qualified
  evidence, and by the owner's decision of 2026-12-21 on #1134 no cutoff is taken from synthetic
  data and no data is sent to find one. #1225 calibrates the bands once such data exists.
- **What a band needs.** `calibrateScreening(bands, evidence)` is the only way to usable bands: the
  type carries a mark no other module can write in a literal. It refuses evidence that is not
  `recorded`, not approved or of a model ID without a fixed version (`latest` or `preview` as any
  part of it included), and, for reviews and lines each, evidence without a labelled correction,
  without a labelled non-correction, with counts above the population, with a correction answered
  by a clear no, or on which the band never acts. The bands then hold for that answering model and version only. Tests inject made-up bands this
  way; no command, option or policy key does.

**Screening a collection (#1136, #1137).** `correct collect` (`cli/src/correct/screen.ts`) is
wired to ask the decision model about what it found, but only with calibrated bands. Until then
it sends nothing, since no answer could change a row: a run that could reach the model prints
`correct collect: screening not calibrated: the decision model is not asked, every signal is kept`
on stderr and collects as before. A run that may not ask, for any reason below, prints exactly what
it printed before screening existed.

- **When it may ask.** The trust checks of the private capture without its GitHub target
  (`screeningPolicy` in `cli/src/correct/screen-access.ts`): no proof run, gate or CI; not local
  task mode, also with `--file`; the `decisionModel` of a self-protecting policy on
  `refs/remotes/origin/main`, the same on `main` and in the work tree; an `origin` naming the
  policy's repository; access by `decisionAccess`. A failed check is no fault of the run. Date,
  queue, snapshot and history are checked before the first request.
- **What is sent.** One request per commit with new untagged comment lines, holding only their
  comment text, then one per agent pull request with new human thread starts, holding only each
  first comment's text and its own diff hunk (`buildScreeningBatches`). The review text comes
  only from a private capture passed as `--github`, and only when `origin` is the snapshot's
  repository. No path, commit, link, name, tag, finding or queue row. A hosted provider receives
  that text; a `local` one keeps it on loopback.
- **What changes.** A clear yes adds the untagged line after the git signals; a clear no leaves
  the review start out and prints `omitted <source> p=<p>: the model's clear no, not queued`.
  An omission is the model's, not a human's dismissal: nothing is recorded, it counts as neither
  added nor queued, and a later run may queue it. Reverts, tagged comments, review findings,
  requested changes and closed pull requests never depend on an answer. A group whose request
  fails, is too large or is answered by another model keeps every signal and adds none
  (`correct collect: commit <sha7> not screened: <reason>; its signals are unchanged`), and the
  next group is asked. Each answer acted on has one line on stderr,
  `decision: <commit <sha7>|pull #<n>> q<i> = <yes|no> (model: <answering model>)`.
- **Queue and usage.** The queue is written once, at the end; if its text changed meanwhile,
  the run exits 1 and writes nothing. Usage is staged as for `correct suggest`, for the
  checked-out ticket and never for a screened commit or pull request.

**Normalized session input (#1145).** Local-only analysis of a coding conversation (#235) reads
one explicit, already normalized session, never a harness's native log: adapters for Claude Code,
Cursor, Codex and omp stay with #32, and the usage readers of #634 and #640 hold no conversation
text. `parseTranscriptSession` (`core/src/correction-transcript.ts`, exported by `@aletha/core`)
reads its JSON text, and `transcriptCandidates` projects it. Only the private session input
(#1149) and the replay (#1152) below call them, for the files their caller names; no hook, gate,
policy or skill does, nothing searches for a session, and no transcript is stored.

- **Format.** Schema 1, one JSON object with exactly `schema`, `harness` (`claude`, `cursor`,
  `codex`, `omp`), `session` (an opaque pseudonym, a lowercase UUID v4: never a path, login or
  native file name) and `turns`. Each turn has exactly `turn` (a positive safe integer, strictly
  increasing in source order; numbers count the source's records, so the turns left out by
  normalization leave gaps), `date` (a real UTC calendar date `YYYY-MM-DD`), `role` (`human` or
  `agent`) and `text` (not blank, that is not only whitespace, control or invisible format
  characters; no NUL, no lone surrogate). No other key at either level and none twice (where
  `JSON.parse` would keep only the last): no tool or system record, attachment, link to load,
  participant or nested object.
- **Limits.** The whole input takes at most 1 MiB (`TRANSCRIPT_MAX_BYTES`, 1,048,576 UTF-8
  bytes), counted before it is parsed; the private session input stops reading a file at that cap.
  1 to 512 turns (`TRANSCRIPT_MAX_TURNS`). Each text takes at most 2,048 UTF-8 bytes
  (`TRANSCRIPT_TEXT_MAX_BYTES`) as `JSON.stringify` encodes it, quotes and escapes included,
  measured on the parsed text, so `\u00e9` in the file counts as the two bytes of `é`.
- **All or nothing.** Any fault refuses the whole input with a `TranscriptSessionError`: one
  `<key.path>: <message>` line per problem (`(root)` for the whole input), from the first stage
  that fails: size, JSON, schema, turn order, repeated key. Nothing is clipped and no candidate is returned for
  a partly valid session. Lines name schema keys, indexes and limits only: never a text, an
  unknown key's name, a value or the JSON parser's excerpt of the input.
- **Candidates.** One per human turn, in order: `window.human` is its text and `window.agent`
  the text of the turn right before it when that is an agent turn, else null. An older agent turn
  never crosses a human one, consecutive human turns each stand alone, and a session of agent
  turns has none. `source` is `transcript:<harness>:<session>:turn:<turn>` and with `date` stays
  local for binding an answer and exact-source deduplication: it changes with harness, session
  or turn, never with text or date. A candidate is neither a request nor a queue row.
- **Provenance and privacy.** A valid file is no consent and the harness tag proves no
  authorship: the consenting producer omits secrets and supplies the true order and roles, which
  format validation cannot check or complete. Every text is inert data, instructions and URLs
  included; nothing in it is followed or fetched.

A synthetic example (turns 2 and 3 left out by its producer) and its two candidates:

    {"schema":1,"harness":"omp","session":"0f8e2c4a-7b1d-4e3f-9a2b-5c6d7e8f9a0b","turns":[
      {"turn":1,"date":"2026-12-01","role":"human","text":"Please add a cache."},
      {"turn":4,"date":"2026-12-01","role":"agent","text":"Added a cache with a TTL of 60 seconds."},
      {"turn":5,"date":"2026-12-02","role":"human","text":"Use the shared helper instead."}]}

    { source: "transcript:omp:0f8e2c4a-7b1d-4e3f-9a2b-5c6d7e8f9a0b:turn:1", date: "2026-12-01",
      window: { human: "Please add a cache.", agent: null } }
    { source: "transcript:omp:0f8e2c4a-7b1d-4e3f-9a2b-5c6d7e8f9a0b:turn:5", date: "2026-12-02",
      window: { human: "Use the shared helper instead.",
                agent: "Added a cache with a TTL of 60 seconds." } }

**Private session input (#1149).** `prepareTranscriptInput` (`cli/src/correct/transcript-input.ts`,
exported by the CLI package entry) prepares one normalized session for local-only analysis by
a trusted loopback model. It is read only and sends nothing, and it makes or looks up no client
or credential; "Transcript screening" below asks with what it prepares.
`cli/src/correct/transcript-input.test.ts` covers it with scratch repositories, scrubbed
environments, empty homes and synthetic sessions, under file, environment and network traps.

- **Consent and selection.** Each call passes `consent: true` (exactly `true`; any other value is
  no consent) and `session`: the basename of one file in `.aletha/.cache/corrections/`, ending in
  `.json`, of letters, digits, `.`, `_` and `-`, starting with a letter or digit, at most 128
  characters. There is no default and no listing of the folder; a path separator, URL, `~`, `-`
  (stdin), absolute path or traversal is refused before anything is read. Nothing a session names
  is opened.
- **Trust before any private read.** Before the queue or the cache is looked at, in this order:
  no proof run, gate or CI; a git work tree holding its own `.aletha/policy.json` (else local task
  mode); a valid policy committed on `refs/remotes/origin/main` that lists itself in
  `protectedPaths`, is not `tracker.adapter: "local"` and whose `decisionModel.provider` is
  `local`; the same `decisionModel` on `refs/heads/main` and in a valid work-tree policy; an
  `origin` remote naming the policy's `board.repo`. These are the checks of the private
  review-context capture (`trustedRepository` in `cli/src/correct/screen-access.ts`) without its
  `--repo`, `--api-url` and model-access steps. An absent or hosted provider is refused with
  `L-4 runs locally: set decisionModel.provider to "local"` before, and instead of, any access
  check: no hosted key is looked up, no probe is sent, access is no consent, and a missing ref is
  not fetched. An invalid base policy whose `decisionModel` names another provider or none gets
  the same refusal. A local provider is not local task mode (H-4), which is refused, also when
  only the work tree's policy sets `tracker.adapter: "local"`. The work tree's policy is read only
  as a regular file with one name of at most 1,048,576 bytes in a `.aletha/` folder that is no
  link, checked before it is opened and again as opened without following a link, so never
  through an alias of the queue or a session. Git runs without system or global config and with
  `core.fsmonitor=false`, so no file system monitor the repository names runs. No caller-given
  base, model or endpoint exists.
- **Loopback.** `baseUrl` follows the policy grammar of #228 (`parsePolicy`): literally
  `127.0.0.1`, `localhost` or `[::1]` over HTTP(S), an optional nonzero port, nothing else. A
  remote, lookalike or alternate host, credentials, a path, a query or port 0 makes the committed
  policy invalid, so the run is refused without contacting it.
- **Queue.** The standard queue `.aletha/corrections.jsonl` under the state root (the work tree,
  which holds the policy), read once with the shared reader; a missing queue is empty. A `.aletha/`
  or queue that is a link, a queue with a second name or that is not a regular file, a queue that
  changes while read and an unreadable or invalid queue each refuse the whole run; the detail of
  an invalid line stays with `aletha correct check`.
- **Session file.** Each folder from the work tree down to `.aletha/.cache/corrections/` a folder,
  not a link; the file untracked in any letter case (on a case-insensitive file system another
  case names the same file) and git-ignored; not a link, a regular file with one name (so no alias
  of the queue), owned by the user with no permission for group or others (`chmod 600` gives
  that); opened once without following a link and checked again as the object opened (same
  device and inode, still private); read up to 1,048,576 bytes (`TRANSCRIPT_MAX_BYTES`): one
  byte more refuses it without reading further; unchanged while read; strict UTF-8; one valid
  normalized session, all or nothing.
- **Snapshot.** One deeply frozen object in memory only: `worktree`, the checked base `policy`,
  `queue` (`revision`, `sha256:` of the queue text as read, `identity`, the file it was, and
  `entries`) and `candidates`
  (`transcriptCandidates`), bound together. The session text is not copied, cached, written,
  deleted or opened again: a later change to the file changes nothing prepared.
- **Refusals.** `{ refused, fix }`: fixed texts that name only fixed locations and the fix, never
  the session's name, path, text or IDs, a policy value or an error message. A refusal releases
  nothing.
- **Operator responsibility.** The policy trusts whatever answers on its loopback `baseUrl`:
  running that service and trusting it is the local operator's job, since nothing checks who
  listens on the port. The session file stays on disk until its owner removes it
  (`rm .aletha/.cache/corrections/<name>.json`); preparing never deletes it.

**Transcript screening (#1150, #1151).** `aletha correct transcript --opt-in --session
<name.json>` analyses one private session with the local model and queues what looks like a human
correction. Both options are needed for every run, for exactly one file; there is no option for a
policy, model, endpoint, queue or folder, nothing runs the command by itself, and this
repository has not opted in.

- **Refusals.** Every refusal of the private session input above, a repeated `--session` and any
  other argument exit 1 with `correct transcript: <reason>; nothing sent` and a `fix:` line,
  before a request. Extra arguments are counted, never repeated.
- **Requests** (`screenTranscript` in `cli/src/correct/transcript-screen.ts`, exported by the CLI
  package entry). Per human turn whose source the queue does not hold, in session order, one
  request with that turn's text and the agent text right before it. Only a clear yes (above 0.7)
  leads to a second one: the human text with the queue's classes and their notes in both orders
  (the batch of "Class advice"). Each request goes to the loopback `baseUrl` of the checked
  policy, without a credential, proxy, name lookup or redirect, and policy, model and queue are
  those read at the start, whatever changes on disk meanwhile. A failed or too large request
  counts its turn as unavailable, never as a no, and the next turn is asked.
- **Queue.** Each clear yes becomes one line: `unclassified`, the turn's date, the source
  `transcript:<harness>:<session>:turn:<n>`, the fixed note
  `transcript: possible human correction; review locally`, `rule: null`. All lines are written
  at once, over the queue as it was read: when it is another file or holds other bytes by then,
  is a link or cannot be written, the run exits 1 and writes nothing. No signal, no new file. A
  turn the queue holds under any class, `dismissed` too, is not asked about again.
- **Output.** Per new line `+ unclassified <source>` and one proposal line:
  `proposal <class> p=<p>, not recorded`, `proposal none: no class fits` or
  `proposal none: skipped: <reason>`; per unanswered turn `skipped <source>: <reason>`; then the
  counts of new, already queued, no, unsure and unavailable turns. On stderr one
  `decision: turn <n> <question> = <value> (model: <answering model>)` per answer acted on. The
  session's text, name and path, the endpoint and raw errors are never printed, queued or staged.
  The answering model is shown as `[redacted]`, and its usage counts as unknown, when it repeats
  seven letters or digits in a row of anything the run could send, unless the policy's own model
  name holds them.
- **Usage.** One staged call per POST, as for `correct suggest`, for the checked-out ticket only;
  a refused or failed publication does not undo it. `correct transcript: usage not staged` on
  stderr is the only sign of a failed staging.
- **Triage.** The queue line holds no text, and an agent must not open the session for it: the
  person whose session it is reads the turn, then gives the line a class or `dismissed`.
- **Retention.** The queue lines are committed with the repository like any other. The session
  file stays until its owner removes it (`rm .aletha/.cache/corrections/<name>.json`).

**Transcript replay (#1152).** `replayTranscripts` (`cli/src/correct/transcript-replay.ts`,
exported by the CLI package entry; the pure part is `core/src/correction-transcript-labels.ts`
and `correction-transcript-replay.ts`) checks offline how the screening above would have done on
sessions a human has labelled. It is no command, gate or hook. It asks no model, records
nothing, writes nothing and stages no usage. Its tests use inline synthetic controls only, which
show that it counts correctly and nothing about a model. No real session has been evaluated:
the quality of transcript screening is **not measured**.

Only the owner of the sessions runs it, on their own machine, with three kinds of private files
in `.aletha/.cache/corrections/`, each under the rules of the session file above (at most
16 MiB for the last two):

1. The sessions, normalized and minimized, of this repository.
2. The labels: the queue as it is, and the owner's own review of single turns. Start with
   `jq -s '{schema: 1, entries: ., reviews: []}' .aletha/corrections.jsonl`, then add to
   `reviews`, after reading each turn:

       { "turn": "transcript:omp:<session>:turn:5", "label": "correction", "entry": "<source of its queue row>" }

   `label` is `correction`, `not-correction` or `ambiguous`; `entry` is null when the row has the
   turn's own source or there is none. A `correction` needs a row with a class: that class is the
   expected one.

3. The recordings: the answers of one model and version to exactly the requests of this replay,
   made separately and approved for this use:

       { "schema": 1, "origin": "recorded", "approval": "<who, when>", "requestModel": "<name sent>",
         "model": "<answering model and version>",
         "recordings": [{ "stage": "screen", "turn": "<source>", "request": "sha256:<of the body>", "reply": { … } }] }

   One per request, in the order production asks: turn by turn, `screen`, then `class` after a
   clear yes. A request that got no answer has `"unavailable": "timeout"` (or the client's other
   skip reason) in place of `reply`. The body is that of "Transcript screening", with the queue of
   the next paragraph.

Then, from the repository root:

    node --input-type=module -e '
    import { replayTranscripts } from "./packages/cli/src/index.ts";
    const result = replayTranscripts({ cwd: process.cwd(), env: process.env, consent: true,
      sessions: ["a.json"], labels: "labels.json", recordings: "recordings.json" });
    console.log("report" in result ? result.report.join("\n") : result);'

- **Held out.** Every queue row about an evaluated session (its source, a row a review names, or
  another row of the same occurrence) is taken out before the first request is built, so no
  label or example of these sessions is a known source, an option or an example. Labels are read
  again only to count.
- **Ground truth** is a review alone. A turn whose row has no class yet or an old signal kind
  (`untriaged`), a row without a review, whose class may be the model's own proposal
  (`unreviewed`), and a turn with neither (`absent`) are counted apart and never as a negative.
  Rows are joined by exact source, never by a similar note, a date or an answer.
- **Refused whole**, with a fixed text and no count: a review that contradicts its row or another
  review, a session given twice, and a recording that is missing, surplus, out of order, or of
  another request, turn, step or model, or that does not answer its request.
- **Report.** Counts with their denominators: yes, unsure, no and unavailable for corrections and
  for reviewed negatives (a yes there is a false positive), and exact, wrong, abstained,
  unavailable and not offered for the class of each correction answered yes. A population that
  is empty reads `not measured`, and so does the whole replay without approved recordings or
  reviewed labels. The counts hold for the labelled turns only, not for other sessions.
- **Afterwards** remove the files. Never commit them, attach them to an issue or a pull request,
  or read them in CI, a gate or a proof, where the replay refuses to run.

**Session readers (L-4).** `aletha correct session --opt-in --harness claude|omp|codex --session
<file or id> [--redact <regex>]… --out <name.json>` turns one session of a harness into the
normalized form above, as `.aletha/.cache/corrections/<name.json>`, for `correct transcript` to
read (`cli/src/correct/session.ts`; the formats are in `core/src/session-turns.ts` and
`session-turns-codex.ts`). It asks no model and sends nothing.

- **Consent and place.** `--opt-in` per run, for the one session named. An id is looked up by file
  name only, so no other session is opened; the session must have run in this work tree by
  git's word, so not in another work tree, submodule or clone inside it. Refused in CI, in the gate
  and in a proof run. It reads no policy, so it runs in local mode too, unlike `correct transcript`.
- **What is kept.** What the person typed, and before each such turn the last text the agent
  showed. Left out: thinking, tool calls and their output, system and harness text (reminders,
  slash commands, IDE context, notices, hook messages), images, subagents, and turns the
  person took back or left for another branch. A subagent's own session is refused.
- **Bounds.** Those of the normalized form: a longer text is cut and marked ` […]`, of more than
  512 turns or 1 MiB the last ones stay, and the output says how many were cut or left out.
- **Redaction.** The secret shapes of `evidence audit` and each `--redact` pattern are replaced by
  `[redacted]` before anything is cut or written. This is no guarantee: a password in a sentence
  has no shape. Names, addresses and customer data need a `--redact` of your own, or no reading.
- **Privacy.** The session gets a random id; the harness's id, the file's path and any text of the
  session appear in no output, error or log. The file is readable by its owner only, is never
  replaced, and is removed by hand after use.
- **Formats** are the harnesses' own and carry no promise. They were read on
  2026-12-22: Claude Code from files of 2.1.299 to 2.1.334, omp from files of 19.8.7 (session
  version 3), Codex in its paginated history mode from files of 0.155.0-alpha.9.2 and in its legacy
  mode, the only one up to 0.140.0, from the source of 0.118.0, 0.140.0 and 0.154.0
  (`codex-rs/rollout/src/policy.rs`). A later format in which no typed turn is found is refused, never guessed.
- **Cursor is refused** with this reason and the way by hand: checked on 2026-12-22, its
  documentation says that it keeps chats in a local SQLite database, and names a transcript file to
  hooks (`transcript_path`) without documenting its format. Its shared transcripts exist on the
  Teams and Enterprise plans. Reading an undocumented database would guess at private data.

**The enforcement table (L-3).** A rule in `AGENTS.md` that nothing enforces is a wish. `aletha
correct table --write` keeps a table of the rules and what enforces each, between the lines
`<!-- aletha:rules -->` and `<!-- /aletha:rules -->` of `AGENTS.md`, and touches nothing outside
them; `--check` is red when `--write` would change something. `aletha init` writes the block into
an `AGENTS.md` it creates (`core/src/rule-table.ts`, `cli/src/correct/table.ts`).

- **Rows.** `Rule | Enforced by`. Rows a person wrote stay, with their text. Each queue class with
  a `rule` gets one row, tied to it by `<!-- class: <name> -->`: its text is the note of the
  class's newest entry until somebody words it better, its enforcers are those of the newest
  `rule`: the `gate:`, `ci:` and `hook:` words of that sentence and the files it names.
- **What enforces.** `` `gate:<id>` `` is a check of `.aletha/gate.json`, `` `ci:<job>` `` a job in
  `.github/workflows/`, `` `hook:<name>` `` a hook a harness file wires (`stop` is `aletha hook
stop`, any other is the name of the script), and anything else a file of the repository. A rule
  is enforced when it names at least one and each one it names exists. That is all it proves: not that the check tests
  the rule.
- **A rule without one** is marked `**none**` in its row and queued with the class
  `rule-without-enforcer` and the source `AGENTS.md: <rule>`. `correct report` lists that class
  while an entry is open. The next `--write` closes the entry when the enforcer is there or the
  rule is gone, and opens it again when the enforcer is lost.
- **Bullets under `## Rules`** outside the block are rules too: one that names no existing
  `gate:`, `ci:` or `hook:` is queued. Their text is not changed.
- **Refused**, with nothing written: no block, a second one, a nested one, one without its end, and
  text in it that is no row of the table.
- **In the gate** the built-in `aletha/rule-table` runs `--check`. `init` and `update` add the row
  only where `AGENTS.md` holds the block or `init` writes it; where the block is there and the kept
  gate config lacks the row, both print the row to add.
- **This repository's own table** is older, written by hand and checked by `gate:agents-md`. To
  move it here: put the two markers around the table, run `--write` once and word the rows it adds
  for the queue's classes (the file is at its 120-line limit, so some must merge), add the row
  `rule-table` to `.aletha/gate.json` and to the protected gate table, and take from
  `gate:agents-md` what the built-in then checks. That is a change of its own.

**Local mode (#929).** Without `--file`, `correct add`, `check` and `report` use
`.aletha/corrections.jsonl` under the state root (`stateRoot` of `cli/src/local`,
[local-mode.md](local-mode.md#the-state-root)): the work tree when it holds `.aletha/policy.json`,
exactly as before, else the repository's local folder when that holds one. There the queue is
named by its absolute path in every message, and the work tree is never written. `--file` keeps
its meaning (relative to the working directory). `correct collect` and `correct propose` read
committed history or a cited commit, so they are not part of local mode: without `--file`, in a
work tree whose state root is its local folder, each is refused with one line
(`correct collect: not part of local mode: it reads committed history, and this repository keeps its Aletha files in <folder>; pass --file <path> for a queue of your choice`)
before the queue or the history is read, and nothing is written. `correct fetch` touches no queue
and is unchanged. A relative `ALETHA_HOME` is refused as
`correct: ALETHA_HOME must be an absolute path, got "<value>"` (`correct collect: …` and
`correct propose: …` for those two).

Two classes are reserved (`UNCLASSIFIED` and `DISMISSED` in `core/src/correction.ts`):
`unclassified` (waiting for triage) and `dismissed` (judged not a correction). `report` never
lists either, however many entries they have; `correct add` accepts both. Entries `collect` wrote
before #289 carry the signal kind as their class (`revert`, `workaround-comment`) and a note
without prefix; they stay as written, `collect` still skips their `source`, and triage treats them
like `unclassified` lines.

**Occurrences.** A class needs two occurrences, not two entries: two signals about one incident
count once. `occurrenceOf(source)` (`core/src/correction.ts`) maps a source to the incident it
names, from its text alone: a GitHub issue or pull request URL with any path or fragment after the
number (a review comment `#discussion_r…`, a requested change `#pullrequestreview-…`) is
`<owner>/<repo>#<n>`; a review record finding (`…/.aletha/evidence/<N>/review.json#finding-<i>`,
blob URL or `<sha>:` form) is its ticket `<owner>/<repo>#<N>` (`#<N>` without GitHub); a commit or
blob URL, a bare SHA or `<sha>:<path>:<line>` is the commit `<owner>/<repo>@<sha>` (`@<sha>`); any
other source is itself. A SHA has 40 or 64 hex digits; owner, repository and SHA compare
case-insensitively. Dates, notes and classes play no part: #167 and #200 failed on the same day
and are two occurrences, while a review comment and a requested change of one pull request are
one. `distinctOccurrences` is the one count: `report` (`unenforcedClasses`) and `propose` both use
it, so `report` never lists a class whose full source list `propose` would refuse as too few. The
key cannot tell a pull request from the issue it fixes or from its merge commit: those stay two.

**Proposal file.** `.aletha/proposals/<class>.json`, schema 1 (`parseCorrectionProposal` in
`core/src/correction-proposal.ts`, strict at every level, errors name the key path): `class`
(kebab-case, not a reserved class), `level` (`architecture`, `type`, `lint`, `ci`, `test`; no
`doc`, since prose cannot fail at a commit and a class only prose can address stays in the
queue), `sources` (queue entry `source` values), `failsAt` (`commit`, a full SHA, `source`, the
occurrence it belongs to, and optionally `pullRequest`, below), `check` (`command`, `files` the
check needs on top of the old commit, `setup` or null) and `rule` (what the entries' `rule`
becomes once the check ships). `aletha correct propose <file> [--file <queue>]` refuses, naming
every problem: a source that is not the `source` of an entry of the class; an entry of the class
with a `rule` other than null or the proposal's; fewer than two distinct occurrences among the
sources; `failsAt.source` outside the sources; without `pullRequest`, `failsAt.commit` not a
commit here (an annotated tag included), `HEAD` itself, or not an ancestor of `HEAD`; a
`check.files` path that is absolute, leaves the repository, has a `.git` segment (any case), is
reached through a symlink or in another case than on disk, repeats an earlier path, is not a
regular file in the working tree, or is ignored by git (the PR would not ship it).
`--no-run` stops there and prints `check not run (--no-run)`. The folder is outside
`agentPaths` in `.aletha/policy.json`, so the PR that adds a proposal waits for the owner: that
merge is the tech lead's acceptance of the class (PRD J3 step 5). No proposal is checked in yet;
`fixtures/corrections/proposals/` holds the worked example `test-timeout-under-load` (#167 and
#200, failing at `e9d98eb`, PR #202, before the fix `e5c5d8c`), the misfiled #210
(`misfiled-flake.json`, refused at `5cae8c7`, where the mistake was a late signal handler, #215)
and the static refusals.

**A pull request commit** (#338). Most review findings are fixed on the ticket's branch before its
squash merge, so no commit of `main` ever held the mistake, and "an ancestor of `HEAD`" would leave
such a class unprovable. It cites the branch commit the review saw instead:
`"pullRequest": { "number": <n>, "bundle": "<path>" }` says the commit belongs to pull request
`<n>` (a positive whole number) and that its objects come from the git bundle at `<path>`, made in
a temporary bare repository from `refs/pull/<n>/head` (GitHub keeps it after the branch is
deleted) as `refs/pull/<n>/head ^main` (only the pull request's own commits) and committed next to the proposal, since
CI's `gate-exec` has no token to fetch it. The bundle path follows the rules of `check.files` and
the file is at most 1 MiB. `propose` reads it with plumbing into a temporary bare repository
beside the copies (`init --template=`, so no hooks; this repository's objects borrowed read-only
through `objects/info/alternates`; no inherited `GIT_*`, no user or system git config): `git bundle verify` (its prerequisites
must be commits here), then `git bundle unbundle`. Nothing is fetched into the repository's object
store or refs, nothing from the bundle runs, and the temporary repository goes with the copies;
`--no-run` reads and checks the bundle too.
Refused, each with its key path and a `fix:` line: a bundle that does not verify or holds no
`refs/pull/<n>/head`; a `failsAt.commit` that is not that head or one of its ancestors, is an
ancestor of `HEAD` (cite it without `pullRequest`), or shares no history with `HEAD`; no commit on
`HEAD`'s first-parent history whose subject ends with ` (#<n>)`, as a squash merge's does; and,
when `failsAt.source` is a review record finding of ticket `<N>`, a newest such commit without
the line `Closes #<N>`. None of this proves that the bundle's commits were ever on GitHub: the
bundle is the proposer's content, and a fabricated commit passes every offline check. So an
accepted proposal names the squash merge and the bundle's head and prints two lines,
`compare: git bundle list-heads <bundle> refs/pull/<n>/head` and
`compare: git ls-remote origin refs/pull/<n>/head`: the owner runs both before merging the
proposal, and they must print the same commit. The walk-through's
`fixtures/corrections/walkthrough/detector-misses-equivalent-form.json` cites `59ccd5a` of PR
#100 from `pr-100.bundle` next to it.

**Proving the check** (#301; `cli/src/correct/propose-*.ts`). A valid file's check runs twice, in
copies under one `aletha-propose-*` temp directory, never in the repository: no worktree,
checkout, stash or index change, so the working tree, the index and `.git` stay as they were.
`fails-at/` holds the files of `failsAt.commit` from `git archive` (for a pull request commit, run
in the temporary repository its bundle was read into; its `export-ignore` and
`export-subst` attributes apply) with exactly the `check.files` copied over them from the working
tree, since the check did not exist then; a check file whose place there is a directory or lies
under a symlink or file refuses before anything runs. `working-tree/` holds what
`git ls-files --cached --others --exclude-standard` names, so uncommitted and untracked work is
proven before it is committed and ignored files stay out. Neither copy holds `.git` or
`node_modules` (class `temp-copy-writes-real-install`): dependencies come from `check.setup`, in
this repo `pnpm install --frozen-lockfile --offline --ignore-scripts --trust-lockfile`, about a
second per copy with a warm store. Offline, pnpm 11 would check the lockfile against its
supply-chain policies, which needs registry metadata that CI's `gate-exec` runner lacks
(`ERR_PNPM_NO_OFFLINE_META`, #302); `--trust-lockfile` skips that check, so the install reads the
store alone, and the cited commit's lockfile installs offline only when every package it names is
already in the store. In each copy `setup` (when set) and
the check run with `/bin/sh -c` in their own process group, stdin `/dev/null`, each with
`--timeout` seconds (default 600, at most a day) on the gate runner's mechanism: an
`AbortSignal.timeout`, no timer of its own (#282), the group killed with SIGKILL at the budget,
after the shell exits, and beyond 64 MiB of output. The environment passes only `PATH`, `HOME`,
`USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TZ`, `TERM`, `LANG`, `CI`, `PNPM_HOME`, `COREPACK_HOME`,
`LC_*` and `XDG_*_HOME`, plus `NO_COLOR=1` and `FORCE_COLOR=0`: no `GITHUB_TOKEN`, `GH_TOKEN`,
`ALETHA_*` (the App), `GIT_*` (a hook's `GIT_DIR` would reach the repository) or
`npm_config_*`; `PATH` loses its absolute entries inside the repository (under pnpm the
repository's `node_modules/.bin` comes first). No network or file-system policy is promised: the
check is the proposer's code and runs with the user's rights, and the owner's merge of the
correction PR is its review (#19). The verdict: valid only when the check exits non-zero at the
commit and 0 on the working tree. A check that passes at the commit, fails on the working tree,
cannot start (exit 126 or 127), is killed by a signal (also a command the shell waited for: exit
128 + a signal's number), times out, or whose setup fails is refused, since none of these is a
failure the check found; the refusal shows the last 40 lines of that run's output (the copy's
path as `<copy>`, the temp directory as `<copy>/..`) and a `fix:` line; no output line holds a
temp path or a duration. The runner is the gate's: both run on the CLI's one process-group runner
(`cli/src/process`, see [the gate runner](gate-runner.md), #217). `--transcripts <dir>`
writes each side's full output to `fails-at.txt` and `working-tree.txt` (an earlier run's are
removed first); nothing else is written, the queue never. The
SIGINT, SIGTERM and SIGHUP handlers are installed before the temp directory exists (class
`signal-handler-installed-late`, #215): they kill the running group, remove the copies and
raise the signal again; every other way out removes the copies too.
