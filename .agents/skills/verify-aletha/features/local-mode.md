---
covers:
  - "packages/cli/src/verify-skill/template/groom-task/**"
  - "packages/cli/src/verify-skill/template/work-task/**"
  - "packages/cli/src/verify-skill/template/review-task/**"
last_verified: 2026-12-18
status: verified
---

# Local mode: a requirement to a verified branch

## Sub-features

- `aletha init --local` sets up the local folder and user-level hooks without a remote.
- `task next` offers the requirement to groom, then its Ready slice to start. Starting freezes
  the proof criteria and checks out the task branch at the local base.
- The installed stop hook blocks on missing evidence and review. `task block` lets the session
  end while the task awaits an answer. Setting it Ready lets work resume on the same branch.
- `task done` refuses a missing proof and a missing review. With both proofs and a current review,
  the hook allows the stop on green and `task done` verifies the branch and closes both tasks.

## How to get to it (user POV)

Run `aletha init --local` in a Git work tree and follow the printed setup steps. File a Markdown
requirement with `aletha task new requirement.md`. Ask the harness to use `aletha-local` to find
`groom-task`, `work-task` and `review-task`. `aletha task list` shows progress; `aletha local path`
prints where Aletha keeps its files. The verified branch stays local and unmerged.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs local-mode`. The driver copies
`fixtures/reference/vite-react` without its install or build and commits it on `main`. It gives
Git and the CLI a fresh home and `ALETHA_HOME`, no credentials and no Git transport. It initializes
Claude Code, links this checkout's ESLint and plugin in the local folder, runs the printed baseline
command and copies `fixtures/verify-generated/vite-react/verify-reference-app` there. `verify list`
must find the three recorded features. The generated gate is used as written.

After `groom: #1`, `start: #2` and a one-file commit, the driver runs the Stop command from the
new user's `.claude/settings.json` through the shell with Claude's JSON input. The first stop must
block with just `evidence` and `review` red. Blocking the task must allow a silent stop without a
new gate round. After resuming, `evidence run` captures the todo command trimming text (exit 0)
and rejecting blanks (exit 1), with the expected output for each. Between them `task done` must
refuse missing P2; after both it must still refuse missing review and leave the slice in progress.
`review hash` must match the independently reviewed fixture diff before the driver writes the
record. `review check` must report it current. A silent stop must now record a green round.
`task done` must re-run both proofs and report a green gate, and `task list` must show exactly two
Done tasks. Every step checks clean Git status, no remote and byte-identical `.git/config`. Only
the task ref may be added, still at the source commit, with `main` untouched.

## Gotchas

- This exercises the written command, not a live harness discovering the user files or following
  the skills. `task pr` goes online and is covered separately by the `task-pr` driver.
- The generated skill supplies the app's maps, not a browser run. The two proofs exercise the
  new command directly. A changed fixture diff needs a new independent review before replay.
- Do not inherit `ALETHA_EVIDENCE_RUN` from the enclosing proof: it would exempt the fixture's
  own evidence check.
