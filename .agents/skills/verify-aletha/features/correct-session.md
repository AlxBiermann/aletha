---
covers:
  - "packages/core/src/session-messages*"
  - "packages/core/src/session-turns*"
  - "packages/cli/src/correct/session*"
  - "packages/cli/src/correct/private-file.ts"
  - "packages/cli/src/usage/named-session.ts"
  - "fixtures/corrections/sessions/**"
last_verified: 2026-12-22
status: verified
---

# correct session

## Sub-features

- `aletha correct session --opt-in --harness claude|omp|codex --session FILE-OR-ID [--redact
REGEX]… --out NAME.json` writes one session of this work tree as a normalized session to
  `.aletha/.cache/corrections/NAME.json`, which `correct transcript` reads. It asks no model and
  sends nothing.
- Kept: what the person typed, and before each such turn the last text the agent showed. Left out:
  thinking, tool calls and output, system and harness text, IDE context, images, subagents and
  branches of the conversation that were left.
- Texts over 2,048 bytes are cut and marked, and only the last turns within 512 turns and 1 MiB are
  kept; the output counts both. Secrets with a known shape and every `--redact` match become
  `[redacted]`, counted too.
- The session gets a random id. No output or error holds text, the harness's id or a path of the
  session. The file is owner-only and never replaced.
- Refused, exit 1, `…; nothing written` and a `fix:`: no `--opt-in`, CI, the gate, a proof run, a
  session of another work tree (one nested in this one too) or that is not found, a link or pipe, a subagent's session, a format without a typed
  turn, a `--redact` that does not compile, and Cursor, whose sessions are in an undocumented
  database.

## How to get to it (user POV)

    aletha correct session --opt-in --harness claude --session SESSION-ID --out monday.json
    aletha correct transcript --opt-in --session monday.json

Read the file first: redaction finds only secrets with a known shape. Remove it afterwards.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs correct-session`. For each harness it puts a
synthetic session (`fixtures/corrections/sessions/`) into a temp home, with the temp work tree and a
token's shape in place of `<WORKTREE>` and `<TOKEN>`, and runs the command there without the
variables of CI, gate and proof runs. It asserts:

- the exact turns, read back with `parseTranscriptSession`, the parser `correct transcript` uses;
- mode `0600`, and neither the session's id, the home, the token nor harness text in file or output;
- a second run refused with the file as it was;
- the same turns from a Codex file of the legacy history mode, without the turn that was taken back;
- the refusals without `--opt-in`, for another work tree, for a Codex subagent and for Cursor.

## Gotchas

- The formats are the harnesses' own; the versions they were read from are in
  `docs/architecture/correction-loop.md`, "Session readers". Never use a real session as a fixture.
- The fixtures hold `<TOKEN>`, not a token: `gate:secrets` would refuse one. The driver builds it.
- Codex writes one of two shapes per file (`paginated` items, `legacy` events); the reader takes the
  items when there are any, never both.
- In a proof run the command refuses, so a driver must pass an environment of its own.
