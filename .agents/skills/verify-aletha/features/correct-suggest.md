---
covers:
  - "packages/cli/src/correct/suggest*"
  - "packages/cli/src/correct/index.ts"
  - "packages/cli/src/testing/suggest-replay-fixture.ts"
  - "packages/core/src/correction-shortlist.ts"
  - "packages/core/src/correction-suggest.ts"
  - "fixtures/corrections/suggest/**"
  - "fixtures/decide/doctor-policy.json"
last_verified: 2026-12-22
status: verified
---

# correct suggest

## Sub-features

- `aletha correct suggest --note "<one sentence>" [--file <path>]` prints advice on which
  existing class of the correction queue a new mistake belongs to. It asks the optional decision
  model only when it runs: registering the command, its help, `correct add`, `check`, `collect`, `report`, `propose` and `fetch` ask nothing,
  whatever the policy configures. It has no endpoint, model or key option; an unknown option
  exits 1 before anything is read. It leaves the queue and evidence unchanged; `correct add`
  still needs the `--class` its caller chooses.
- Opt-in. The policy is found as `decide doctor` finds it: `.aletha/policy.json` of the work tree
  when one is there, else of the repository's local folder, from any subdirectory. No policy, or
  one without `decisionModel`, prints `skipped: not configured` and exits 0 before the queue is
  read, so even an invalid queue does not matter then. A policy that is there and unusable
  (invalid JSON, a schema problem, a dangling link) exits 1 with
  `correct suggest: invalid policy; nothing sent` and
  `fix: run aletha policy check .aletha/policy.json from the <work tree root|repository's local folder>`;
  the next location is never tried. A relative `ALETHA_HOME` in a work tree without a policy of
  its own, or a policy file outside any work tree, exits 1 with
  `correct suggest: cannot locate policy; nothing sent`. `--file` selects a queue only: a policy
  next to that file plays no part.
- Queue. The one `report` reads: `.aletha/corrections.jsonl` under the state root, or `--file`
  relative to the working directory. A missing or empty queue, or one whose classes are all
  `unclassified`, `dismissed`, `revert` or `workaround-comment`, prints `no class fits` and exits 0
  without a request and without creating a file. An unreadable or invalid queue exits 1 with
  `correct suggest: <file> is unreadable or invalid; nothing sent` and
  `fix: run aletha correct check (with the same --file, if any) and correct each line it names`;
  the lines themselves are left to `check`, because the JSON parser's message quotes the line.
  A missing `--note` is commander's `error: required option '--note <note>' not specified`; a
  blank one exits 1 with `correct suggest: --note is blank; nothing sent`, and a note that is not
  quoted as one argument with `correct suggest: <n> unexpected argument(s); nothing sent`, which
  counts the extra words and does not repeat them. Commander reads a word that looks like an
  option before the command runs: an unknown one (`-x`, `--force`; a lone `-`, a negative number
  and a word after `--` are counted instead) is refused and named like any other mistyped option,
  and `-h`, `--file` or `--note` is taken as that option.
- Request. One `POST /v1/systemone` through the `decide` entry
  (`packages/cli/src/decide/index.ts`), with the body `model` (the configured name), `state`
  (`{"note":"<the note>"}` as JSON text) and `questions`: `forward` and `reverse`, two Choices
  over the same options in opposite orders, and `forwardFits` and `reverseFits`, their companion
  questions. An option is `class:<name>` with the description `{"class":"<name>","notes":[…]}`,
  one per shortlisted class: every reusable class in name order, or with more than 255 the 255
  that share most words with the note. A hosted provider receives exactly this; a local provider
  keeps it on loopback, without an `Authorization` header. No source, date, rule, other key,
  pruned or ineligible row, path or file content is sent, and no source is fetched.
- Output. Exactly one line on stdout and exit 0. `<class> p=<p>` when both orders select the same
  class, each with a companion above 0.7 and a probability of the selected option of at least
  0.7; `<p>` is the lower of the two probabilities as reported, not rounded. `no class fits` when
  the model answered and a companion, a probability or the two orders do not agree.
  `skipped: <reason>` when there is no usable answer: `no access` (a hosted provider without
  `TYPESAFE_API_KEY`), `timeout`, `network error`, `HTTP <status>`, `invalid JSON`,
  `invalid response` (a reply that does not match the batch, such as a missing reverse answer).
  A skip never carries a part of the reply.
- Decisions. Under a printed class, stderr has four lines,
  `decision: <question> = <value> (model: <answering model>)` for `forward`, `forwardFits`,
  `reverse` and `reverseFits`, with the model that answered, not the configured alias. `no class
fits` and a skip print no decisions: the options of an abstention are recommendations the
  command rejects. The answering model is shown only as a plain model ID that repeats nothing the
  command sent, else as `[redacted]`. The note, the queue's notes, raw errors, endpoints,
  credentials and payloads are never printed.
- Usage (#1138). The shared `invocation` stages one call per POST in the private usage cache
  of the checked-out work ticket, never a ticket named by `--file` or the note. All four
  questions go together. Agreement, a companion veto and disagreement each keep the answering
  model and the reported input and output counts. A dispatch without reliable usage is
  `unknown`; no dispatch or no ticket means no record. If staging fails, the only addition is
  `correct suggest: usage not staged` on stderr. No retry for accounting. Only `usage record`
  imports calls; a second import does not count them again. `runCorrectSuggest` still returns
  the answering model and input count on an answered batch and none on a skip.
- Offline evaluation (#1106), a test and not a command: `suggest-replay.test.ts` asks the action
  once for every row of a frozen queue projection whose real class has at least two rows
  (`unclassified`, `dismissed`, `revert` and `workaround-comment` are no real class; a class with
  a `rule` is). The row is taken out by its position, its note is the `--note`, and every other
  row is the scratch queue, so a singleton stays as a distractor and the held-out class keeps its
  other examples. A loopback stub answers each request with one fixed reply that is bound to the
  SHA-256 of the exact request body. The row's recorded class is read only afterwards, by the
  scorer, which prints one line:
  `<origin> replay: eligible=<n> exact=<n> wrong=<n> abstained=<n> skipped=<n> shortlist-misses=<n>`.
  `exact` is the recorded class printed, `wrong` another class printed, `abstained` is
  `no class fits`, `skipped` a `skipped:` line; the four add up to `eligible`.
  `shortlist-misses` counts, besides their outcome, the folds whose request did not offer the
  recorded class (pruned at 255). It changes no queue, policy, ledger, gate or command, and it
  requires no accuracy.

## How to get to it (user POV)

In a repository whose `.aletha/policy.json` names a `decisionModel`
(`docs/architecture/init-policy.md`), while classifying a new mistake:

    aletha correct suggest --note "Shipped the change without capturing a proof run."

prints for example `missing-evidence p=0.7`, with the four `decision:` lines on stderr. Then
`aletha correct add --class missing-evidence --source … --note …` records it, or any other class:
the suggestion binds nothing. Without a decision model the line is `skipped: not configured`.
During development the command is `node packages/cli/src/bin.ts correct suggest …`. The rules
are in `docs/architecture/correction-loop.md`, "Class advice".

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs correct-suggest`. It starts a
`node:http` System One stub on `127.0.0.1` on a port the OS picks and, for each of four examples,
makes a fresh git repository (`initScratchGit`) under a home of its own, with a scrubbed
environment, the policy `fixtures/decide/doctor-policy.json` and the queue
`fixtures/corrections/suggest/queue.jsonl` as `.aletha/corrections.jsonl`. The queue holds 256
reusable classes (two `missing-evidence` rows, `wrong-layer`, `zz-pruned`, 253 `synthetic-…`
fillers), one row each of `unclassified`, `dismissed` and `revert`, a `rule`, an extra key and
marked sources. The replies are `fixtures/corrections/suggest/replies.json`; it names only the
selected options, and the stub adds probability 0 for every other option the request asked. It
asserts stdout, stderr and the exit code exactly. Each repository is on ticket 7 with its
queue, policy, evidence and review committed. Before any import the drive compares every file
under the home outside Git with its original digest: only the expected private pending call
may be new, and nothing may change or disappear:

- off, the work tree's policy without `decisionModel` while the policy in the repository's local
  folder names the stub: `skipped: not configured`, no request;
- agreement, both orders selecting `missing-evidence` at 0.94 and 0.7 with low confidence:
  `missing-evidence p=0.7` and the four `decision:` lines naming `kev-1.0`, not the alias
  `kev-latest`;
- disagreement, `missing-evidence` at 0.91 against `wrong-layer` at 0.9: `no class fits`, nothing
  on stderr;
- the stub answering 503 with a marked body: `skipped: HTTP 503`.

For each of the three dispatched examples it asserts exactly one `POST /v1/systemone` without
an `Authorization` header, whose body has only `model`, `state` and `questions`, the note as
state, the 255 shortlisted classes with their notes as forward options, the same options
reversed, both companions listing them, and none of: the pruned class `zz-pruned` and its note,
the notes of the ineligible rows, a source, a date, the rule, the extra key, the queue's file
name or the repository's path.

Then it runs `aletha usage record --allow-none` separately. It checks that the stub sees no
new request, the pending file is retired and the usage file holds exactly its call: one
`kev-1.0` measurement (4,211 input and 8 output tokens) on agreement or disagreement, one
unknown on HTTP 503. With no model there is no staged file and no request.

The offline evaluation is not part of the drive. Run it with

    pnpm exec vitest run --config vitest.config.ts packages/cli/src/correct/suggest-replay.test.ts --reporter=verbose

It reads two committed files, and `fixtures/decide/doctor-policy.json` as the base of the scratch
policy, and nothing else of this repository: no `.aletha/corrections.jsonl`, no git object, no
policy of this repository or of a user, no home and no service.

- `fixtures/corrections/suggest/replay/queue.json` is the projection: `entries`, the class and
  the note of every row in queue order, and as provenance `source` (the queue's path and the
  commit it was read at), `rows`, `eligible` and `digest`, the SHA-256 of
  `JSON.stringify(entries.map((row) => [row.class, row.note]))`. No source link, date or rule.
  Taken once at `3ddc9d1f`: 29 rows, 23 classes, 12 eligible rows in 6 classes.
- `fixtures/corrections/suggest/replay/answers.json` holds one recording per fold in fold order:
  `request` (the body's digest), `status` and `reply`, the System One reply sent as it is. Its
  `origin` is `synthetic` and its `method` says how: no model, each order selects the first
  presented class that shares most distinct words with the note, with probability 1, and its
  companion is 1 when a word is shared, else 0, all from the request text alone. A tie therefore
  selects a different class in each order, which the command reads as `no class fits`.

Each fold runs `runCorrectSuggest` in the test process, in a fresh repository
(`initScratchGit`) under a home of its own whose policy is `fixtures/decide/doctor-policy.json`
with the stub as `local` provider and the model name `offline-replay`; the rows get the date
`2000-01-01`, the source `https://example.invalid/replay/<row>` and no rule. The helper is
`packages/cli/src/testing/suggest-replay-fixture.ts` (`suggestReplay` of the testing entry). The
test asserts that the frozen projection gives the same lines twice, that every request went to the
stub and matched its recording, that no file of the scratch home changed, that the eligible count
equals one counted in the test, and that the committed answers are exactly what the baseline
gives again. Controls with hand-checkable rows cover the folds, the four outcomes with a
shortlist miss, and the refusals: a stale projection digest, answers of another projection, a
missing, an extra and a wrongly bound recording end the replay without a score, as does a file
whose `schema` is not 1, and nothing is asked in a recording's place. On a snapshot of at most 255
classes a shortlist miss fails the test: it would be a row the helper counts although the
shortlist does not offer its class.

To take a new snapshot, review every note first: a projection is committed text, so no secret,
personal data or link may be in it (the test refuses `http` links and any key but `class` and
`note`). Then write both files and format them:

    rev=$(git log -1 --format=%H -- .aletha/corrections.jsonl)
    git show "$rev:.aletha/corrections.jsonl" | node --input-type=module -e '
    import { text } from "node:stream/consumers";
    import { suggestReplay } from "./packages/cli/src/testing/index.ts";
    const projection = suggestReplay.project(await text(process.stdin), process.argv[1]);
    console.log(JSON.stringify(projection, null, 2));' "$rev" > fixtures/corrections/suggest/replay/queue.json
    node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { runCorrectSuggest } from "./packages/cli/src/correct/suggest.ts";
    import { suggestReplay } from "./packages/cli/src/testing/index.ts";
    const queue = JSON.parse(readFileSync("fixtures/corrections/suggest/replay/queue.json", "utf8"));
    console.log(JSON.stringify(await suggestReplay.synthesize(runCorrectSuggest, queue), null, 2));' > fixtures/corrections/suggest/replay/answers.json
    pnpm exec prettier --write fixtures/corrections/suggest/replay

## Gotchas

- The stub and the CLI are two processes: the driver and the tests start the CLI with an async
  `spawn`, because a blocking `spawnSync` (or the tests' `runCli`) would keep the stub in the
  calling process from answering until the 10 s deadline.
- The tests (`packages/cli/src/correct/suggest.test.ts`) use small inline queues. A timeout, an
  HTTP error, invalid JSON and a hosted provider without a key are tested in process with every
  `fetch` replaced: a real timeout would take the client's 10 s, and no test may hold a key or
  reach a hosted service.
- 429 and 529 are retried by the shared client after 1 s and 2 s, so the drive uses 503, which
  is one request.
- `p` prints the number as JavaScript writes it (`0.7`, `0.94`, `0.8333333333333334`): rounding
  could show a probability the model did not report.
- A model ID with a colon, a slash or a dot before a letter (a host name) shows as `[redacted]`
  in the decision lines; the advice line is not affected.
- The suggestion can only name a class the queue already has. For a new kind of mistake
  `no class fits` is the expected line.
- `packages/cli/src/correct/index.ts` registers every `correct` subcommand, so a change to another
  one drifts this map too: drive `correct-suggest` again. The pure selection and agreement rules
  live in `packages/core/src/correction-shortlist.ts` and `correction-suggest.ts` with their own
  tests; a change there changes what this drive's stub sees.
- This map does not cover `packages/cli/src/decide/**`: the transport, its skip reasons and the
  loopback rule belong to the map `decide-doctor.md`. A change there can still change a line of
  this drive (`skipped: HTTP 503`, the request's fields); `suggest.test.ts` pins the same lines
  and runs with the suite.
- The replay's line starts with the answers' `origin`. `synthetic replay: …` measures a word
  count, not a model: on the snapshot it reads
  `eligible=12 exact=10 wrong=1 abstained=1 skipped=0 shortlist-misses=0`, which says that most
  repeated notes share words with their class's other notes and nothing about what a model
  would advise. With 23 classes nothing is pruned, so the snapshot cannot show a shortlist
  miss; the control with 256 classes does.
- Recordings of a real provider go through the same `replay` and `score`: an `answers.json` with
  its own `origin`, the projection's digest and one recording per fold. Record them only with the
  consent of whoever owns the notes, since a hosted provider receives them, and keep them out of
  this fixture unless that is agreed; the test then prints `<origin> replay: …`.
- The digests bind the body byte for byte: the policy's model name, the wording of the questions
  in `packages/core/src/correction-suggest.ts`, the order of the options and every note. A
  change to any of them ends the replay at the first fold it reaches with
  `the request does not match its recording; nothing replaced`; regenerate `answers.json` with the
  commands above and review the diff. Two rows with the same class and the same note give the
  same request, so they hold two recordings with one digest.
- `packages/cli/src/correct/index.ts` registers every `correct` subcommand: #1135 gave `fetch`
  the `--with-review-context` option and its help, and `decide` the non-sending
  `decisionAccess` check, which the capture uses and `suggest` does not; `suggest` asks exactly
  as before and the `correct-suggest` drive ran again unchanged. #1149 added the re-export of
  `prepareTranscriptInput`, which registers no subcommand and asks no model; the
  `correct-suggest` drive ran again unchanged.
- The helper sits under `packages/cli/src/testing/`, not next to its test: `gate:dead-code`
  judges a file under `correct/` that only tests reach as production code. It imports neither
  `correct` nor `decide`, so the test passes `runCorrectSuggest` in; `gate:boundaries` keeps the
  gate, ratchet and map tests that share the testing entry away from decision code.
- #1196 added the `correct transcript` subcommand, which asks the class batch of this map about
  a turn of a private session (map `correct-transcript.md`), and moved the decision lines and the
  rule for showing a model ID to `packages/cli/src/correct/model-id.ts`. `suggest` prints and asks
  as before, and the `correct-suggest` drive ran again unchanged.
- #1231 registered `correct session` and `correct table`, which ask no model; `suggest` is
  unchanged.
