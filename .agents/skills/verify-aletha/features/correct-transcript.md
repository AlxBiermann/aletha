---
covers:
  - "packages/cli/src/correct/transcript*"
  - "packages/cli/src/correct/model-id.ts"
  - "packages/cli/src/correct/queue.ts"
  - "packages/cli/src/correct/index.ts"
  - "packages/cli/src/testing/transcript-fixture.ts"
  - "packages/core/src/correction-transcript*"
  - "fixtures/corrections/transcript/**"
last_verified: 2026-12-22
status: verified
---

# correct transcript

## Sub-features

- `aletha correct transcript --opt-in --session <name.json>` asks the local decision model, for
  each human turn of one private, normalized session, whether the human corrects the agent, and
  queues each clear yes as `unclassified`. Both options are required each time; the session is one
  basename in `.aletha/.cache/corrections/`. There is no option for a policy, model, endpoint,
  queue or folder. Registering the command, its help and every other `correct` command read no
  session and ask this model nothing about one.
- Refusals exit 1 before any request, with `correct transcript: <reason>; nothing sent` and a
  `fix:` line: no opt-in and no session are commander's `error: required option … not specified`;
  a second `--session`; any other argument, counted and not repeated; every refusal of the
  private session input (#1149), among them CI, the gate, a proof run, local task mode, a hosted
  or missing provider (`L-4 runs locally: set decisionModel.provider to "local"`), a base URL that
  is not loopback, an invalid queue and an invalid session.
- Requests go only to the loopback `baseUrl` of the checked policy, one after another in session
  order, without a credential: `{"human":…,"agent":…}` and one question per turn the queue does
  not hold, then after a clear yes `{"note":<human text>}` with the queue's classes in both
  orders. Policy, model and queue are those read at the start.
- Output: `+ unclassified <source>` and an indented proposal line per new entry,
  `skipped <source>: <reason>` per turn without an answer, a summary with five counts, and with a
  new entry a `triage:` line. Each answer acted on is one stderr line,
  `decision: turn <n> <question> = <value> (model: <id>)`. Exit 0 also when the model could not be
  reached: those turns are unavailable, not no.
- The queue is written once, at the end, by `publishQueue` (`queue.ts`, which `add` and `collect`
  use too): over the same file with the same bytes only, else exit 1 and nothing written. A
  rerun asks only about turns the queue does not hold, dismissed ones included.
- Usage: one staged call per POST for the checked-out ticket; see `correct-suggest.md`.
- `replayTranscripts` (#1152, `transcript-replay.ts`, exported by the CLI package entry) is an
  offline evaluation and no command: with consent it reads named private sessions, labels and
  approved recordings, holds the evaluated sessions out of the queue, replays the same steps and
  returns counts, or `not measured`. It asks no model and writes nothing.

## How to get to it (user POV)

In a repository whose `main` opted in to a local `decisionModel`
(`docs/architecture/init-policy.md`), with a session you normalized yourself
(`docs/architecture/correction-loop.md`, "Normalized session input"):

    chmod 600 .aletha/.cache/corrections/monday.json
    aletha correct transcript --opt-in --session monday.json

Then read each queued turn in your own session, give its line a class or `dismissed`, and remove
the file. During development the command is `node packages/cli/src/bin.ts correct transcript …`.
The rules and the recipe of the replay are in `docs/architecture/correction-loop.md`,
"Transcript screening" and "Transcript replay".

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs correct-transcript`. It starts a
`node:http` System One stub on `127.0.0.1` on a port the OS picks, and makes fresh repositories
(`initScratchGit`) under homes of their own, opted in on `refs/remotes/origin/main`, on ticket 7,
with `fixtures/corrections/transcript/session.json` as the private session. The replies are
`fixtures/corrections/transcript/replies.json`, by step and turn; null is an HTTP 503. It asserts:

- without `--opt-in`, and with a hosted policy: exit 1, no request, no staged call, the queue as
  it was;
- the consented run: nine keyless POSTs in turn order with exactly the texts allowed and no
  source, date, path or link; agreement (`proposal missing-evidence p=0.7`), disagreement
  (`no class fits`), a failed class request and a failed screening request; exactly three new
  rows; nine staged calls;
- the second run: only the three turns still open are asked about, and the queue is unchanged.

## Gotchas

- The driver scrubs the environment: `evidence.mjs run` sets `CI` and `ALETHA_EVIDENCE_RUN`, and
  the command refuses under either.
- The tests are `transcript-screen.test.ts` (requests, egress, failures),
  `transcript-accounting.test.ts` (usage), `transcript.test.ts` (the command and its publication)
  and `transcript-replay.test.ts` (the replay), next to the sources. They run the command in the
  test process, so the stub in it can answer; refused runs use `runCli`.
- The shipped session, replies and every test text are synthetic. Never add a real session,
  label or recording to a fixture, a test or an issue.
- An answering model ID that repeats seven letters or digits in a row of the session or the
  queue's notes shows as `[redacted]` and is staged as unknown, unless the policy's model name
  holds them. A session that quotes the model's version can cause that without any harm meant.
- A failed screening is asked again by the next run; it leaves no line and no record.
- `transcript:` sources are their own occurrence (`occurrenceOf`): two corrected turns of one
  session count twice in `correct report`.
- `aletha correct session` (map `correct-session.md`) writes a session of Claude Code, omp or
  Codex in the form this command reads; #1231 changed nothing here but what `core` exports.
