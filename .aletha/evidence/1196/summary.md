## Summary

This batch finishes local-only transcript screening (L-4) and wires model screening into `aletha correct collect` (L-1), as seven tickets asked. New for users: `aletha correct transcript --opt-in --session <name.json>` asks a local model about one private session and queues each likely correction without its text. `collect` queues exactly what it queued before: by your decision on #1134 its bands are "not calibrated", so it asks no model at all. The website now names the commands that call GitHub and those that ask a model. This repository has not opted in, and no real session, label or comment was read or sent.

## Changes

- #1150, #1151: `correct transcript` needs both options on every run and refuses with exit 1 before any request without a trusted local model, a private session file and a valid queue.
- Each clear yes becomes one `unclassified` line with a fixed note. A class the model proposes is printed, not recorded, and a rerun does not ask about queued turns again.
- The queue is written once. `correct transcript`, `add` and `collect` now refuse when it changed since they read it, instead of overwriting the change.
- #1134: the reader of screening answers omits and adds nothing until bands come with recorded, approved evidence. Synthetic data is refused as evidence.
- #1136, #1137: when a run of `collect` could reach the policy's model, it prints one line on stderr saying that screening is not calibrated. All other output is unchanged.
- #1152: `replayTranscripts` in the CLI package checks transcript screening offline against labels you reviewed and approved recordings. It is no command, and without such data it answers `not measured`.
- Usage: a model name that repeats private text of the same run is recorded as unknown. A name your policy already holds is now measured even when a question contains the same letters.
- #1160: the corrections and CLI pages list `correct suggest` and `correct transcript`; the claims "goes online" and "has no model" are gone.

## After merge

none

## Risks and deviations

- #1136 and #1137 asked for requests during `collect`. Without calibrated bands an answer could change nothing, so nothing is sent. The request path is built and tested with injected bands only; #1225 calibrates it and needs data only you can provide.
- Two rejecting cases of #1134 are not here: calibration data that overlaps the held-out groups, and a recording made for another request. Without recordings there is nothing to check, so both moved to the proof criteria of #1225.
- The batch started with L-4 and #1160; #1134, #1136 and #1137 joined after your decision, so the proof criteria changed after the start.
- The label join and the counting of #1152 are in `packages/core`, not in the CLI file the ticket named, because `core` holds the pure logic and the schema library.
- The quality of transcript screening is not measured. It uses the shared cutoffs of 0.3 and 0.7, and a wrong yes costs one line to dismiss.
- `docs/site/cli.html` also has uncommitted edits in your main checkout. The hunks here are in other paragraphs, so a merge should be clean.

## Untested until merge

none
