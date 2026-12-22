---
covers:
  - "packages/cli/src/hook/stop.ts"
  - "packages/cli/src/hook/state.ts"
  - "packages/cli/src/hook/reason.ts"
  - "packages/cli/src/hook/reflect*"
  - "packages/cli/src/hook/codecs.ts"
  - "packages/cli/src/hook/index.ts"
  - "packages/cli/src/hook/hook.test.ts"
  - "packages/cli/src/hook/blocked-task.test.ts"
  - "packages/cli/src/hook/usage*"
  - "packages/cli/src/hook/rounds*"
  - "packages/cli/src/hook/start*"
  - "packages/cli/src/hook/fingerprint*"
  - "packages/cli/src/hook/untouched.test.ts"
  - "packages/cli/src/hook/local*"
  - "packages/core/src/stop-guard*"
  - "packages/core/src/session-start*"
  - "fixtures/hook/repo/**"
  - "fixtures/hook/input/**"
  - "fixtures/usage/**"
last_verified: 2026-12-22
status: verified
---

# hook stop

## Sub-features

- `aletha hook stop --harness claude|omp|cursor|codex [--config <path>] [--base <ref>]` is the
  stop gate a harness calls when a session wants to end. It reads the harness's stop-hook JSON from
  stdin, works from the top level of the git work tree it runs in, and prints the verdict on stdout
  in the harness's format. Exit code 0 for every verdict. A missing or unknown `--harness` is a
  usage error (exit 1, `Allowed choices are claude, omp, cursor, codex.`): no verdict can be
  rendered, so this is an install error; Claude Code and Cursor then let the stop proceed (Codex
  documents only exit 0 and 2 for `Stop`).
- When it gates: on a ticket branch, `branchPrefix` of `.aletha/policy.json` followed by
  `<N>-…` (`issueFromBranch`; the prefix is read, never a literal). Any other branch and a
  detached HEAD may stop, and so may ticket `N` while `.aletha/.cache/blocked-<N>` exists. That
  marker is the escape for a human decision, the product's replacement for Stage 0's
  `ticket.mjs block`: any workflow creates it (Stage 0's `block`, the user's tooling, `touch`), and
  whoever resumes the ticket removes it. The policy is read first: a missing or invalid policy
  blocks on any branch, since without its branch prefix no branch is known to be safe.
- On a ticket branch it runs `aletha gate run --changed` in-process (`runGate` of
  `packages/cli/src/gate`) in the work tree's top level with `--config` (default
  `.aletha/gate.json`, relative to the top level) and `--base` (default the policy's `base`, else
  `refs/remotes/origin/main`, #923), within the config's budget (`budgetSeconds`, default 120 s). It
  passes no `--root`: the work tree is both judge and judged tree, so the checks' `ALETHA_GATE_ROOT`
  and `ALETHA_GATE_JUDGE` both name the top level. With the config's `stop.skip` (#209; schema in
  feature map `gate-run`) it runs every other check (`--only`), so a check too slow for the stop
  gate (a whole test suite) is left to the gate before the merge; the report then lists only the
  checks that ran. Without it every check runs.
- A run the budget cut off before any check that finished was red (`runGate`'s `outOfBudget`: every
  red check was killed by the budget or not run; one that exited by itself as the budget ran out
  counts as finished) is no verdict on the change (#209): the stop is allowed in the harness's
  allow format, stderr says
  `hook stop: the gate's budget ended before <ids> finished and no check that finished is red, so the stop goes through without a verdict on them; leave them to the gate before the merge. The loop guard's count is unchanged.`
  (`it` for one check), and the loop guard's state is neither counted nor cleared. A run with a
  check that finished red blocks as before, its report also naming the checks timed out or not
  run. What keeps an unjudged change from merging is outside the hook: the gate the repository
  runs before the merge (here pre-push and the required CI checks).
- Reason of a block: the gate report capped at 60 lines (the first 58, `… <n> more lines`, the last
  line), a blank line, then the next step, one line. On a ticket branch (a red gate, or a gate
  refusal) it is the config's `stop.next` when the config sets one, every `{issue}` replaced by the
  ticket's number (`stopNext` of `packages/core/src/stop-guard.ts`; schema in feature map
  `gate-run`), else:
  ``Fix the cause; the session can end once the gate is green. Blocked on a human decision: record it as your workflow says (`.aletha/.cache/blocked-<N>` lets the session stop).``
  The hook reads the config for `stop.next` before the checks run, with the gate's own reader
  (`readGateConfig` of `packages/cli/src/gate`, from the same top level `runGate` then reads it
  from again for the checks), so the two cannot disagree about which file is the config; a config
  that reader refuses (missing, not JSON or invalid: a blank or multi-line `stop.next`, an unknown
  placeholder) has no `stop.next`, and the gate's refusal naming the key path is the report.
  `stop.next` is data from whatever file `--config`
  names: it is printed as the reason's next step, never run, never handed to a shell, and the
  number is inserted literally. The schema keeps it to one line, so the reason stays the capped
  report plus one line however long the text is. Example, this repo's Stage 0 wording:
  ``"stop": { "next": "Fix the cause, then finish with `node tools/ticket.mjs ship`. Blocked on a human decision: `node tools/ticket.mjs block {issue} \"<question>\"`." }``.
  For a policy problem the next step says that a policy that cannot be read keeps the stop gate
  closed and names `aletha policy check`; for any other failure, that the stop gate could not
  judge the session. Neither comes from the config.
- Loop guard (`guardStop` in `packages/core/src/stop-guard.ts`, pure), harness-neutral. The
  codec turns stdin into `active` (`true`: this stop follows a continuation the hook asked for;
  `false`: a fresh stop; absent: the harness does not say) and `session` (the harness's session
  id, if sent). It gives a red session `stop.rounds` blocks in a row (gate config, 1 to 8, default
  3, `stopRounds`; schema in feature map `gate-run`); a config the gate refuses, and a policy or
  other failure without a ticket number, get 3. Green: allow, state removed. A saved state of
  another session counts as none. A
  stop is a continuation when `active` is `true`, or when `active` is absent and a state is saved.
  Red and not a continuation: block, state `{ "session", "hash": null, "blocks": 1, "handoff": false }`
  (`true` with `rounds` 1): a fresh stop restarts the count and clears `handoff`. Red and a
  continuation: allowed, state removed, only when the saved state says `"handoff": true`; else
  block, saving the hash and counting one more. That block is the hand-over round
  (`"handoff": true`) when it reaches `rounds`, or when the report hash equals the saved one (no
  progress). Its reason ends with the hand-over step instead of the next step: the config's
  `stop.handoff`, every `{issue}` the ticket's number and every `{rounds}` the round's number (the
  blocks in a row, this one included; `stopHandoff`), else (`ticketHandoff`, the same numbers)
  ``Round {rounds} and the gate is still red: stop fixing. Hand over to a human: say what each round tried and what is still red, as your workflow says (`.aletha/.cache/blocked-<N>` lets the session stop).``
  Like `stop.next` it is data: printed, never run, the numbers inserted literally. For a policy
  problem or any other failure without a ticket number the next step stays and
  `Last round: the next stop is let through.` is appended to it. With the default, three differing
  reports get block, block, hand-over block, release; the same report every time gets the same
  (the fresh block saves no hash, so the third stop is the first repeat). A state saved without
  `handoff` (by the guard before #343) reads as `false`: its next red continuation gets the
  hand-over block, never a silent release. The hash is
  sha256 of the full report with durations and clock times replaced by `<t>` (`normalizeReport`),
  so a difference past the 60-line cap is progress.
- State file: one per work tree, `.aletha/.cache/stop-state.json` under its top level (git-ignored,
  so every worktree has its own), written as a temp file renamed over it; unreadable or invalid
  content counts as none. Outside a git work tree it lives under the working directory.
- `--local` (#926, `docs/architecture/local-mode.md`): for a hook in a harness's user-level
  files. With it the hook gates only a repository whose state root is its local folder
  (`localSides`, `packages/cli/src/hook/local.ts`, on `workTreeTop` and `stateRoot` of
  `packages/cli/src/local`). Outside a git work tree, in a work tree that holds
  `.aletha/policy.json` and in a repository without a local folder with a policy it prints the
  harness's allow, nothing on stderr, and reads and writes no other file, an aborted stop
  included. A relative `ALETHA_HOME` (whether there is a local folder cannot be told) also allows,
  with `hook stop: ALETHA_HOME must be an absolute path, got "…"; whether this repository has a
local folder is unknown, so the stop goes through ungated` on stderr. Otherwise it judges as
  without `--local`, every file under the local folder: the policy (branch prefix, `usage`,
  `base`; a bad one is named by its absolute path), the stop state, the blocked marker (the
  default next and hand-over steps name its absolute path), the usage and the rounds file. The
  session-start record is read there too, but `aletha hook start` has no `--local` and writes it
  in the work tree, so a session that changed nothing is not exempted in local mode. The gate runs without a config path in the work tree's top level, so
  `runGate` judges it with the local folder's `.aletha/gate.json` and the local folder as judge
  (feature map `gate-run`). `--local` with `--config` is a commander usage error (exit 1). All
  work trees of a repository share the local folder and so the stop state: a session in a second
  work tree counts as a new session. `packages/cli/src/hook/local.test.ts` proves it per harness.
- Token usage (#635, `docs/architecture/usage.md`): on a ticket branch every stop that is not an
  abort appends the session's totals per model to `.aletha/evidence/<N>/usage.jsonl`, whatever the
  verdict; with `"usage": "local"` in the policy to `.aletha/.cache/usage/<N>.jsonl`. The stdin
  field decides the format: `transcript_path` is read as a Claude Code transcript, `session_file`
  (sent by the omp extension) as an omp session file; under `--harness codex` `transcript_path` is
  read as a Codex session file, compressed (`.zst`) or not (#1208); the session id is `session_id`.
  Under `--harness cursor` nothing is recorded. No line is added when the session's totals
  equal its last line, the session used no tokens, or stdin names no session file; a session file
  that cannot be read or a broken usage file records nothing and adds one stderr line such as
  `hook stop: token usage not recorded: line 1: not JSON`, the verdict unchanged. The hook module
  exports this recording (`recordUsage`) for `aletha usage record` (#640), which records a ticket's
  sessions the same way without a stop. Both check advisory calls against ticket N in either
  location. Calls never replace a session snapshot or trigger an append. A foreign or malformed
  call makes the file invalid; the stop still returns the gate's verdict.
- Reflection (#1206, `docs/architecture/correction-loop.md`): with the config's
  `stop.reflect.afterMinutes` (whole minutes from 1; without the key, off) the first green stop of a
  session at least that old is answered with a block whose reason starts
  `The gate is green and nothing is wrong. This session is <m> minutes old`, names the `correct`
  skill, `aletha correct add` and `aletha evidence rerun`, and ends `You are asked only once.` The
  age is that of the session's start record, so a session without one (Cursor, Codex, local mode) is
  never asked, nor is a red, cut-off, untouched or aborted stop. The marker is
  `.aletha/.cache/sessions/<sha256 of the id>.reflect` (`asked`, then `answered`); when it cannot be
  written the session is not asked. The loop guard's state and the rounds file see the asked stop as
  green, and the stop after it counts as a fresh one. `packages/cli/src/hook/reflect.test.ts` proves
  the cases.
- Rounds (#865, `docs/architecture/break-rate.md`): every stop the gate judged on a ticket branch
  appends one line to `.aletha/evidence/<N>/rounds.jsonl` (`recordRound`,
  `packages/cli/src/hook/rounds.ts`), also with `"usage": "local"`:
  `{"schema":1,"at":…,"source":"stop","session":<session_id or null>,"verdict":…,"red":[…]}`.
  `verdict` is `green`, `handoff` for the block the loop guard marks as the hand-over round, and
  `red` for every other red stop, the release after the hand-over round and the release because
  the state could not be saved included; `red` is `runGate`'s `red`, the failed checks in file
  order (`[]` for a refused gate config). Nothing is recorded for an aborted stop, off a ticket
  branch, with the `blocked-<N>` marker, for an untouched session, for a gate the budget cut off,
  or for a failure (git, policy, internal error). The line is written after the guard's state is
  saved; a file that cannot be written records nothing and adds one stderr line
  `hook stop: rounds not recorded: <message>`, the verdict and the state unchanged.
  The shared rounds writer refuses links in the evidence path, multiple links to the same file
  and nonregular destinations; a FIFO cannot block a stop.
  `packages/cli/src/hook/rounds.test.ts` proves the cases; the driver drives a red and a green
  stop and one with the marker.
- Session start (#731, `docs/architecture/session-start.md`): `aletha hook start --harness claude|omp`
  is the hook a harness calls when a session starts. It reads `session_id` from stdin (Claude
  Code's `SessionStart` also sends `source`: `startup`, `resume`, `clear`, `compact`; omp's
  extension sends `{"session_id": …}` from `session_start` and `session_switch`) and writes
  `.aletha/.cache/sessions/<sha256 of the id>.json` = `{"session":"<id>","fingerprint":"<64 hex>"}`
  under the work tree's top level. The first record of an id wins: a later start of the same id,
  whatever its `source`, keeps it; an invalid record or one of another id
  (`parseSessionStart(text, session)` reads either as none) is replaced. The fingerprint
  (`workTreeFingerprint`, `packages/cli/src/hook/fingerprint.ts`) is sha256 over the branch
  (`detached` without one), HEAD's oid (`unborn` before the first commit), each entry of
  `git status --porcelain=v2 -z --untracked-files=all` and what the work tree holds at every path
  it names (absent, a symlink's target, a file's executable bit and content hash, or `other` for a
  directory). Left out: git-ignored files, `.aletha/.cache/` (its paths dropped from the status in
  code, not by a pathspec; a rename into it still counts as the deletion of its original), the
  stop hook's `.aletha/evidence/<N>/usage.jsonl` and `rounds.jsonl` (dropped the same way, #865;
  any other bundle file counts) and edits inside an untracked nested repository or a submodule.
  git runs without
  `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_*_PATHSPECS` and kin (`gitEnv` in
  `packages/core/src/git-env.ts`, which `aletha ratchet check --base` uses too). Exit 0 with empty
  stdout every time; no session id (`hook start: stdin names no session_id; nothing recorded`), no
  git work tree (`hook start: the working directory is not in a git work tree; nothing recorded`),
  a symlink on the record's folder (`hook start: .aletha/.cache is a symlink; nothing recorded`),
  a file that cannot be read (`hook start: EACCES; nothing recorded`) or a write failure
  (`hook start: cannot write <path> (<code>); nothing recorded`) record nothing. A missing or
  unknown `--harness` is a usage error naming `claude, omp` (exit 1);
  `packages/cli/src/hook/start.test.ts`, `fingerprint.test.ts` and
  `packages/core/src/session-start.test.ts` prove the cases.
- A session that changed nothing (#732, `docs/architecture/session-start.md`): on a ticket branch
  without its `blocked-<N>` marker the stop hook first reads the record of the stop's session
  (`session` of the stop input, any codec). When it is there, valid for that id, and the work
  tree's fingerprint now equals the recorded one, the stop is allowed in the harness's allow format
  with the stderr line
  `hook stop: this session changed nothing in the work tree since it started, so the gate of #<N> is left to the session working on it; the stop goes through.`:
  the gate does not run, the loop guard's state is neither saved nor removed (it may be the
  working session's), and no usage line or round is recorded for ticket N. The fingerprint is
  taken before anything is recorded and leaves the usage and rounds files out, so another
  session's judged stop in between does not gate this one. The gate runs if the session id is
  missing, the record is missing, unreadable, invalid or another id's, or the fingerprint differs
  (whoever changed the tree). It also runs if git fails or a listed file cannot be read: an
  unavailable fingerprint never counts as a match.
  A session that changed files and changed them back is untouched.
- Case table (`packages/cli/src/hook/hook.test.ts` proves every row, `untouched.test.ts` the
  rows of a recorded session; the driver drives the rows marked "driven"):

  | Case                                                                             | Verdict                                                                                                                                                        |
  | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | not a ticket branch, detached HEAD (driven)                                      | allow; the gate does not run; state untouched                                                                                                                  |
  | ticket branch with its `blocked-<N>` marker (driven)                             | allow                                                                                                                                                          |
  | the stop's session has a start record and the fingerprint is unchanged (driven)  | allow; stderr note; the gate does not run; state untouched; no usage line                                                                                      |
  | that session changed the tree (driven), or no session id, record or valid record | gated as the other rows say                                                                                                                                    |
  | gate green (driven)                                                              | allow; state removed                                                                                                                                           |
  | gate red, also checks timed out or not run in the budget (driven)                | block with the report; loop guard (red driven)                                                                                                                 |
  | budget cut off, every red check timed out or not run (driven)                    | allow; stderr names those checks; state untouched, no round counted                                                                                            |
  | config sets `stop.skip` (driven)                                                 | only the other checks run; verdict on them                                                                                                                     |
  | `stop.skip` names no check, a check twice, every check, or is empty              | the config is invalid: block with its refusal naming `stop.skip`; loop guard                                                                                   |
  | gate refused: no or invalid config, a base not resolving                         | block with the refusal; loop guard (missing config driven)                                                                                                     |
  | gate red or refused, the config sets `stop.next` (driven for the four harnesses) | block; the reason ends with `stop.next`, every `{issue}` the ticket's number, instead of the default next step                                                 |
  | `stop.next` blank, multi-line or with an unknown placeholder                     | the config is invalid: block with its refusal naming `stop.next`, then the default next step                                                                   |
  | red continuation reaching `stop.rounds` or repeating the saved report (driven)   | the hand-over round: block; the reason ends with `stop.handoff`, `{issue}` and `{rounds}` filled in, else the default hand-over step                           |
  | red continuation after the hand-over round (driven)                              | allow; state removed                                                                                                                                           |
  | `stop.rounds` not 1 to 8; `stop.handoff` blank, multi-line, unknown placeholder  | the config is invalid: block with its refusal naming the key, then the default steps and 3 rounds                                                              |
  | policy missing or invalid                                                        | block with its problems; loop guard (invalid driven)                                                                                                           |
  | not in a git work tree                                                           | block with git's message; loop guard                                                                                                                           |
  | any other exception in the hook                                                  | block with `hook stop: internal error: <message>`; loop guard                                                                                                  |
  | stdin empty, not JSON, or not an object                                          | read as `{}`: `active` absent                                                                                                                                  |
  | Cursor `status: "aborted"` (driven)                                              | allow before anything is judged: the gate does not run; the state is removed (ends the loop), also outside a git work tree                                     |
  | Cursor `status: "error"` (driven)                                                | gated like `completed`                                                                                                                                         |
  | Cursor `loop_count` missing or not an integer ≥ 0                                | `active` absent: a saved state marks the continuation                                                                                                          |
  | state file unreadable or invalid                                                 | as no state                                                                                                                                                    |
  | state file cannot be written                                                     | a fresh stop (`active: false`) is blocked, the reason ending with the write error; any other is allowed, error on stderr: the only release without a hand-over |
  | `--harness` missing or unknown (unknown driven)                                  | usage error naming the four harnesses, exit 1                                                                                                                  |
  | the harness kills the hook at its timeout (SIGTERM)                              | the running check is killed and the hook ends by the signal without a verdict; the harness decides                                                             |

- Claude Code codec (`--harness claude`): stdin `stop_hook_active` (boolean) is `active`,
  `session_id` (non-empty string) is `session`; block = stdout `{"decision":"block","reason":…}`,
  allow = no output. Source: https://code.claude.com/docs/en/hooks, sections "Stop", "Stop decision
  control", "Common input fields" and the hook `timeout` field, read 2026-11-22 for Claude Code
  2.1.326.
- omp codec (`--harness omp`): the same stdin fields, as the omp extension sends them; block =
  `{"block":true,"reason":…}`, allow = `{"block":false}`, the shape this repo's
  `.omp/hooks/pre/aletha.ts` reads from its launcher `tools/hooks/stop.mjs --harness omp`. Source: omp
  19.1.0 docs `omp://extensions.md` (`session_stop`; "Most dispatched handlers have a 30-second
  budget") and `omp://skills/authoring-extensions.md` (the event's `stop_hook_active`), read
  2026-11-22.
- Cursor codec (`--harness cursor`): stdin `loop_count` ("how many times the stop hook has
  already triggered an automatic follow-up for this conversation (starts at 0)"; an integer ≥ 0,
  else absent) gives `active` = `loop_count > 0`; `conversation_id` ("Stable ID of the
  conversation across many turns"; non-empty string) is `session`; `status: "aborted"` (exactly
  that string) is allowed before anything is judged and removes the state, `completed`, `error` and
  anything else are gated. `stop_hook_active` means nothing
  here: Cursor does not send it. Block = stdout `{"followup_message":<reason>}` ("Cursor will
  automatically submit it as the next user message"), allow = `{}`. Source:
  https://cursor.com/docs/hooks, sections "stop", "Common schema", "Per-Script Configuration
  Options" (`timeout`, `loop_limit`, `failClosed`), "Command-Based Hooks" (exit codes) and
  "Configuration" (merging), and https://cursor.com/docs/reference/third-party-hooks, read
  2026-11-22; Cursor 3.31.15 was the stable release that day (`https://cursor.com/api/download`).
- Codex codec (`--harness codex`): stdin `stop_hook_active` ("Whether this turn was already
  continued by `Stop`"; boolean) is `active`, `session_id` ("Current Codex session id") is
  `session`. Codex has a stop hook that can hold the turn: block = stdout
  `{"decision":"block","reason":…}`, which "doesn't reject the turn. Instead, it tells Codex to
  continue and automatically creates a new continuation prompt that acts as a new user prompt,
  using your `reason` as that prompt text". Allow = `{}`, because "`Stop` expects JSON on `stdout`
  when it exits `0`. Plain text output is invalid for this event." Source:
  https://learn.chatgpt.com/docs/hooks (https://developers.openai.com/codex/hooks redirects there),
  sections "Stop", "Common input fields", "Common output fields", "Config shape", "Review and
  trust hooks", "Where Codex looks for hooks" and "Large hook output", read 2026-11-22; the page
  describes the current release, `rust-v0.171.0` (openai/codex, 2026-11-20). No Codex or Cursor
  binary ran: the codecs follow the documented contracts.
- The loop guard as a state machine (#1096), checked by `aletha map lint` and compared edge by edge
  with `guardStop` in `packages/cli/src/map/states.test.ts`. Its bounds: one session whose harness
  sends no `active`, no saved state at the start, `stop.rounds` 3, and at each stop either the same
  red report or a green gate. Left out: other sessions, `active`, a red report that changes, other
  round counts, `blocked-<N>`, a budget cut-off, and a harness or a state file that fails.

```aletha-states
{
  "schema": 1,
  "states": ["clear", "blocked-once", "blocked-twice", "hand-over-requested"],
  "initial": "clear",
  "events": ["red", "green"],
  "transitions": [
    { "from": "clear", "event": "red", "to": "blocked-once", "outcome": "block" },
    { "from": "clear", "event": "green", "to": "clear", "outcome": "release" },
    { "from": "blocked-once", "event": "red", "to": "blocked-twice", "outcome": "block" },
    { "from": "blocked-once", "event": "green", "to": "clear", "outcome": "release" },
    { "from": "blocked-twice", "event": "red", "to": "hand-over-requested", "outcome": "hand-over" },
    { "from": "blocked-twice", "event": "green", "to": "clear", "outcome": "release" },
    { "from": "hand-over-requested", "event": "red", "to": "clear", "outcome": "release" },
    { "from": "hand-over-requested", "event": "green", "to": "clear", "outcome": "release" }
  ],
  "rules": [
    {
      "name": "red-is-released-only-after-the-hand-over",
      "event": "red",
      "outcome": "release",
      "from": ["hand-over-requested"]
    }
  ]
}
```

## How to get to it (user POV)

This repo's Claude Code and omp hooks call it through the launcher
`tools/hooks/stop.mjs --harness claude|omp` (#246): it runs
`node tools/vendor/aletha.mjs hook stop --harness omp` with its own checkout's top level as
working directory (a worktree session judges the worktree) and the harness's stdin unchanged, and
prints the verdict in the calling harness's format: omp's codec prints a verdict for allow too, so
a bundle that exits 0 without judging is not read as Claude Code's silent allow. It fails closed
when the bundle gives no verdict (missing, a non-zero exit, more than 170 s, no verdict on
stdout): a fresh stop is held with the cause and `git checkout origin/main -- tools/vendor/aletha.mjs`,
a continuation goes with the cause on stderr, as the hook does when its state cannot be saved.
Elsewhere, Claude Code, in
`.claude/settings.json`:
`{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"aletha hook stop --harness claude","timeout":180}]}]}}`.
omp: an extension whose `session_stop` handler runs `aletha hook stop --harness omp`
synchronously with stdin
`{"stop_hook_active": event.stop_hook_active, "session_id": ctx.sessionManager.getSessionId()}`
and maps `{"block":true,"reason":…}` to the advisory return
`{ continue: true, additionalContext: reason }` (this repo's choice, see "Gotchas"). Cursor, in
`.cursor/hooks.json` (project hooks run from
the project root in a trusted workspace):
`{"version":1,"hooks":{"stop":[{"command":"aletha hook stop --harness cursor","timeout":180,"loop_limit":null}]}}`.
Codex, in a trusted project's `.codex/hooks.json` or `$CODEX_HOME/hooks.json`:
`{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"aletha hook stop --harness codex","timeout":180}]}]}}`;
Codex then lists the hook for review, and it runs only once the user trusts it. By hand, from a
ticket branch:
`printf '{"stop_hook_active":false}' | node packages/cli/src/bin.ts hook stop --harness claude`.
A user sees nothing on a green gate; on a red one the session continues with the report and the
next step (in Cursor and Codex as the next user prompt); the last of `stop.rounds` rounds ends with
the hand-over step, and the stop after it goes through.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs hook-stop`. Each step copies
`fixtures/hook/repo/` (a policy with `branchPrefix` `bot/`; `red.json` with `always-green` and
`always-red`, which prints `red on purpose` with `fix: make it green`; `next.json`, `red.json` plus
`stop.next` with `{issue}` twice; `handoff.json`, `red.json` plus `stop.rounds` 2 and
`stop.handoff` with `{issue}` and `{rounds}`; `green.json`; `changing.json`, whose check prints
another random number every run; `skip.json`, budget 5 s, `red.json`'s checks plus `waits`,
which waits for a file that never appears, and `stop.skip` naming `always-red` and `waits`;
`skip-unknown.json`, whose `stop.skip` names `nope`; `cut-off.json`, budget 5 s, `quick`, then
`waits`, then `after`; `red-cut-off.json`, budget 5 s,
`red-first`, which prints `red on purpose`, then `waits`) into an `aletha-verify-*`
temp directory, commits it on `main`, points `refs/remotes/origin/main` at that commit and checks
out `bot/7-probe`. It asserts the whole stdout and the exit code of each call: Claude Code and omp
block the red gate with the same reason (report plus the `blocked-7` next step) and the fresh block
is saved as `{"session":null,"hash":null,"blocks":1,"handoff":false}`; a fresh stop and three
`stop_hook_active` continuations, then four stops with `{}`, give block, block, the hand-over block
(the default hand-over step, `Round 3`) and a release with the state file removed; a state saved
without `handoff`, as the guard before #343 wrote it, gets the hand-over block, then the release;
`changing.json` blocks two continuations with the next step, the third with the hand-over step and
releases the fourth; a green gate allows in both
formats and removes the state; the `blocked-7` marker, branch `scratch`, branch `7-probe` under
this repo's own `branchPrefix` (read from its policy; no ticket branch under the fixture's) and a
detached HEAD allow a red gate; `--config nope.json` blocks with the
gate's refusal; a policy without `branchPrefix` blocks with the policy problem; `--harness nope`
exits 1 naming the four harnesses. `next.json` blocks under `claude`, `omp`, `cursor` and `codex`
with a reason that ends with its `stop.next`, both `{issue}` filled in with 7, and `red.json` still
ends on the default next step. `handoff.json` blocks under the four harnesses with the default
next step, then ends the second round's reason with its `stop.handoff`, `{issue}` filled in with 7
and `{rounds}` with 2, and lets the third stop go in each harness's allow format. Cursor and Codex
get the stop input of their documentation
(`fixtures/hook/input/cursor-stop.json`, `codex-stop.json`) with the field under test replaced:
Cursor blocks the red gate with `{"followup_message":…}` and the state records `conv-123`;
`loop_count` 1 blocks, a new turn's `loop_count` 0 restarts the count, then `loop_count` 1 blocks,
2 is the hand-over round and 3 is released (`{}`) with the state removed; `status: "aborted"` is
allowed and removes the saved
state, `status: "error"` is blocked, a green gate gets `{}`. Codex blocks the red gate with
`{"decision":"block",…}` and records `thr_123`; one `stop_hook_active` continuation blocks, the
next is the hand-over round, the one after it is released with `{}`, and a green gate gets `{}`.
`skip.json` is allowed (the only check left is green; without the skip the red check would block); `skip-unknown.json` blocks with the gate's
refusal `stop.skip.0: no check has the id "nope"`. After a red block (state `blocks` 1),
`cut-off.json` is allowed under Claude Code and omp with
`hook stop: the gate's budget ended before waits, after finished and no check that finished is red, …`
on stderr, and the state file still reads `blocks` 1; `red-cut-off.json` then blocks a fresh
stop with `red-first`'s output and `waits` timed out, counted as round 1. Last, with a copy of
`fixtures/usage/claude-transcript.jsonl` named as `transcript_path`, a green stop on the ticket
branch writes one line to `.aletha/evidence/7/usage.jsonl` (two models, opus first), and a second
stop of the same session adds none. Session `s-rounds` then stops red on `red.json` (blocked) and
green on `green.json` (allowed), and once more on `red.json` with `.aletha/.cache/blocked-7`
(allowed): `.aletha/evidence/7/rounds.jsonl` holds two lines, `red` naming `always-red` and
`green` with none. Then `hook start`: Claude Code's `SessionStart` input
(`session_id` `s-start`, `source` `startup`) exits 0 with empty stdout and stderr and writes one
record of `s-start` with a 64-hex fingerprint; after an edit of the tracked `red.json`, the same
session's `resume` and omp's `{"session_id":"s-start"}` leave that record byte for byte; `{}` says
`hook start: stdin names no session_id; nothing recorded` and an empty temp directory says
`hook start: the working directory is not in a git work tree; nothing recorded`, both on stderr
with empty stdout, and the copy still holds one record.

Then the reminder: `s-long` and `s-short` are started, their records set 61 minutes and 1 minute
back, and `red.json` edited so that neither is untouched. With `stop.reflect.afterMinutes` 60 in a
green config `s-short` may stop; with the key in a red config `s-long` gets the red block alone; in the
green one it gets the follow-up once, and its next two stops go
through. With `green.json`, which lacks the key, `s-long` is not asked.

The last step, local mode: the copy without its `.aletha/`, which goes to the local folder
`aletha local path` names under a temp `ALETHA_HOME` (policy with `base: refs/heads/main`,
`red.json` as `.aletha/gate.json`). `--local` lets `main` stop; on `bot/7-probe` Claude Code and
omp block with the report and the marker's absolute path in the local folder, the state is saved
there, and the marker there lets the session stop; `--local --config` is a usage error; outside
git (only the owner marker in the folder afterwards) and in a repository without a local folder
(codex, `{}`) it is silent; the work tree stays clean. One step before it commits `red.json` as
the tracked `.aletha/gate.json`: without `--local` the red gate blocks, with it cursor gets `{}`
and the work tree is unchanged.

## Gotchas

- `packages/cli/src/hook/index.ts` also registers `aletha hook edit` (#623, feature map
  `hook-edit`), which shares `hookObject` from `codecs.ts` and `capReport` from `reason.ts`; the
  stop hook's codecs, verdicts and flags are unchanged by it.
- Harness timeouts must leave room above the gate budget (120 s by default; reading the config and
  listing the changed files come on top): budget + 30 s. Claude Code runs command hooks with a
  600 s default `timeout` (this repo's hook sets 180 s); a hook it times out, or one exiting
  non-zero other than 2, is a non-blocking error and the stop proceeds. omp abandons an async
  handler after 30 s, so the extension must spawn the hook synchronously with its own timeout
  (`.omp/hooks/pre/aletha.ts` gives 180 s). Cursor's default `timeout` is an unnamed "platform
  default", so set it; a crash, timeout or exit other than 0 and 2 fails open unless the hook sets
  `failClosed: true`. Codex's default is 600 s. A harness killing the hook earlier lets a red gate
  pass.
- Harness caps differ: Claude Code ends a turn after 8 stop-hook continuations in a row (reset when
  Claude calls a tool; `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`); omp caps advisory
  `{ continue: true, additionalContext }` returns at 8, but a `{ decision: "block", reason }`
  return keeps blocking until the hook allows, so there the Aletha loop guard is the only escape.
  This repo's extension returns the advisory form (#246), so omp's cap is a second end to a loop
  next to the loop guard. Cursor ends follow-ups after `loop_limit` per
  script, default 5 for hooks in `.cursor/hooks.json`: enough for the default 3 rounds, but it
  would cut a `stop.rounds` of 6 to 8 before the hand-over round, so the install above sets
  `"loop_limit": null` and leaves the end to the loop guard, which always comes (the hand-over round
  after `stop.rounds` blocks or at the first repeated report, then one release). Codex documents no
  continuation cap of its own; the loop guard is the only one there. `stop.rounds` stops at 8 for
  Claude Code: with 8, the eighth block is the hand-over round, Claude Code honours it as its
  eighth continuation, and the ninth stop, whose block it would override, is the guard's release
  anyway. A harness that cuts first (a lower `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` or `loop_limit`)
  ends the turn red without the hand-over text reaching the agent; the next fresh stop restarts the
  count and clears `handoff`.
- Cursor runs the Stop hooks of `.claude/settings.json` too, when "Include Third-Party Plugins,
  Skills, and Other Configs" is on (Cursor Settings → Agents → Third-Party Imports; on by default),
  takes their `{"decision":"block","reason":…}` as a follow-up and applies no loop limit to them
  (`loop_limit` default `null` for Claude Code hooks). Its documented stop input has no
  `stop_hook_active`, so the Claude codec run by Cursor never sees `active`; the loop guard still
  ends such a loop: the hand-over round at the first repeated report or after `stop.rounds` blocks
  in a row, then the release. Install the stop hook for Cursor in one of the two files, not both,
  or the gate runs twice
  per stop. Which `followup_message` then wins is documented both ways: the hooks page says the
  last response wins, so the lower-priority `.claude/settings.json` one; the third-party-hooks page
  says higher-priority sources take precedence. In a repo that keeps the Claude Code hook, either
  turn that import off or rely on it and lose the `loop_count` and `aborted` handling. Installing
  hooks is `aletha init`'s job (#24).
- Codex launches matching hooks concurrently and runs a command registered in two files twice;
  register the stop hook in one file, or two runs race on one state file. In a linked git worktree
  Codex may read the project's hooks from the main checkout, but the hook runs in the session's
  `cwd`, so the worktree's own state file and branch count. Codex trusts a hook by the hash of its
  definition: editing the command asks for review again. A continuation prompt above about 2,500
  tokens is spilled to a file under `<temp_dir>/hook_outputs/` and the model sees a head-and-tail
  preview; the 60-line cap keeps most reasons below that.
- Stale state needs a harness that sends no `active`: a stop the harness marks fresh
  (`active: false`, as Claude Code, Codex and the omp extension send, and Cursor through
  `loop_count` 0) always restarts the count. Without `active` (Cursor running Claude Code hooks), a
  turn interrupted after two or more blocks leaves a state with a hash, and the next turn's first
  red stop with the same report gets the hand-over block, or, after an interrupted hand-over round
  (`"handoff": true`), is released without a block (a different `session_id` would count
  as a new session; Cursor's stays the same across turns). A stop the budget cut off (#209) also
  ends a turn with the state left as it was, `"handoff": true` included, so without `active` the
  next red stop is released the same way. Cursor's docs count `loop_count` "for
  this conversation" and do not say that a new user message resets it. The Cursor codec therefore
  removes the state when the user aborts, so an interrupted loop leaves nothing behind either way;
  only a turn that ends otherwise in the middle of a loop (Cursor's own `loop_limit`, a crash)
  still leaves the gap if `loop_count` does not reset. A live Cursor session settles it.
- `aletha/map-drift` sees committed changes only, so the stop hook flags drift after the commit
  that causes it; the full gate at push and in CI catches the rest. Enough for a stop gate, which
  narrows what an agent can leave behind and is no merge decision.
- Unit tests call `stopHook` with a fake gate runner for the guard's paths and the real `runGate`
  for configs; the SIGTERM row lets the check send SIGTERM to the hook (its parent) instead of
  waiting on a timer.
- On the local tracker, `aletha task block <N> "<question>"` creates `blocked-<N>` and
  `aletha task set <N> --status Ready` removes it. `blocked-task.test.ts` exercises both
  decisions against a red `hook stop --local`. Other workflows manage their own markers.
- A budget cut-off cannot tell load from a check the change made hang: both let the stop through
  without a verdict (#209). The stop gate is the agent's early signal, not the merge decision; a
  repository that uses `aletha hook stop` needs a gate before the merge that runs every check
  without that budget. The stderr line of a cut-off is for logs and the user, not the agent: an
  allowing verdict carries no reason to the model in any of the four formats, and this repo's omp
  extension reads only the verdict. A check in `stop.skip` is never judged at a stop; keep the stop gate's checks fast
  enough to finish under the load several sessions make, and leave the slow ones to that gate.
