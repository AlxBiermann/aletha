## Summary

The ticket asked for the input of local-only conversation analysis (#235): one explicit, already
normalized coding session, validated in pure core and exported through `@aletha/core`, not a
reader of any harness's native logs. `parseTranscriptSession` accepts a strict schema-1 JSON text
within fixed byte, turn and text limits and refuses anything else as a whole, with diagnostics that
never repeat the input's text. `transcriptCandidates` turns a valid session into one candidate per
human turn, paired only with the agent turn right before it. Nothing calls either yet: no command,
hook, gate, policy or skill changes for a user of the repo.

## Changes

- New `packages/core/src/correction-transcript.ts`: schema 1 with exactly `schema`, `harness`
  (`claude`, `cursor`, `codex`, `omp`), `session` (a lowercase UUID v4 pseudonym) and `turns`;
  each turn exactly `turn` (positive safe integer, strictly increasing), `date` (a real
  `YYYY-MM-DD` date), `role` (`human` or `agent`) and `text` (not only whitespace, control or
  invisible characters, no NUL, no lone surrogate). A key given twice is refused rather than
  letting `JSON.parse` keep the last one.
- Limits, exported as constants: the whole input at most 1,048,576 UTF-8 bytes, counted before
  parsing; 1 to 512 turns; each text at most 2,048 UTF-8 bytes as `JSON.stringify` encodes it,
  quotes and escapes included.
- Any fault throws `TranscriptSessionError` with `<key.path>: <message>` lines that name only
  schema keys, indexes and limits: no text, unknown key name, value or JSON parser excerpt.
- Each candidate holds `window.human` and `window.agent` (the immediately preceding agent text or
  null) plus a local `source` `transcript:<harness>:<session>:turn:<turn>` and `date`; the source
  changes with harness, session or turn, never with text or date, and keeps gaps in turn numbers.
- `docs/architecture/correction-loop.md` documents format, limits, all-or-nothing refusal,
  provenance and privacy boundary with a synthetic example; the `correct` feature map records the
  re-drive, which passed unchanged.

## After merge

none

## Risks and deviations

- An "immediately previous turn" is the previous turn in the normalized list, whatever the gap
  between turn numbers: a tool record the producer left out between an agent and a human turn does
  not keep the agent text out of the window.
- The parser takes the file as a string; the CLI that will read a file must decode it as strict
  UTF-8 and stop at the byte cap while reading, as the ticket leaves to it.

## Untested until merge

none
