---
covers:
  - "packages/cli/src/hook/**"
  - "packages/core/src/stop-guard*"
  - "fixtures/hook/**"
last_verified: 2026-11-22
status: verified
---

# hook stop

## Sub-features

- `trellis hook stop --harness claude|omp [--config <path>] [--base <ref>]` is the stop gate a
  harness calls when a session wants to end. It reads the harness's stop-hook JSON from stdin,
  works from the top level of the git work tree it runs in, and prints the verdict on stdout in
  the harness's format. Exit code 0 for every verdict. A missing or unknown `--harness` is a usage
  error (exit 1, `Allowed choices are claude, omp.`): no verdict can be rendered, so this is an
  install error, and Claude Code then lets the stop proceed.
- When it gates: on a ticket branch, `branchPrefix` of `.trellis/policy.json` followed by
  `<N>-…` (`issueFromBranch`; the prefix is read, never a literal). Any other branch and a
  detached HEAD may stop, and so may ticket `N` while `.trellis/.cache/blocked-<N>` exists. That
  marker is the escape for a human decision, the product's replacement for Stage 0's
  `ticket.mjs block`: any workflow creates it (Stage 0's `block`, the user's tooling, `touch`), and
  whoever resumes the ticket removes it. The policy is read first: a missing or invalid policy
  blocks on any branch, since without its branch prefix no branch is known to be safe.
- On a ticket branch it runs `trellis gate run --changed` in-process (`runGate` of
  `packages/cli/src/gate`) in the work tree's top level with `--config` (default
  `.trellis/gate.json`, relative to the top level) and `--base` (default
  `refs/remotes/origin/main`), within the config's budget (`budgetSeconds`, default 120 s).
- Reason of a block: the gate report capped at 60 lines (the first 58, `… <n> more lines`, the last
  line), a blank line, then the next step. On a ticket branch:
  ``Fix the cause; the session can end once the gate is green. Blocked on a human decision: record it as your workflow says (`.trellis/.cache/blocked-<N>` lets the session stop).``
  For a policy problem it says that a policy that cannot be read keeps the stop gate closed and
  names `trellis policy check`; for any other failure, that the stop gate could not judge the
  session.
- Loop guard (`guardStop` in `packages/core/src/stop-guard.ts`, pure), harness-neutral. The
  codec turns stdin into `active` (`true`: this stop follows a continuation the hook asked for;
  `false`: a fresh stop; absent: the harness does not say) and `session` (the harness's session
  id, if sent). Green: allow, state removed. A saved state of another session counts as none. A
  stop is a continuation when `active` is `true`, or when `active` is absent and a state is saved.
  Red and not a continuation: block, state `{ "session", "hash": null, "blocks": 1 }`. Red and a
  continuation: allowed, state removed, when the report hash equals the saved one (no progress) or
  8 blocks in a row were given; else block, saving the hash and counting one more. The hash is
  sha256 of the full report with durations and clock times replaced by `<t>` (`normalizeReport`),
  so a difference past the 60-line cap is progress.
- State file: one per work tree, `.trellis/.cache/stop-state.json` under its top level (git-ignored,
  so every worktree has its own), written as a temp file renamed over it; unreadable or invalid
  content counts as none. Outside a git work tree it lives under the working directory.
- Case table (`packages/cli/src/hook/hook.test.ts` proves every row; the driver drives the rows
  marked "driven"):

  | Case                                                     | Verdict                                                                                                                                                        |
  | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | not a ticket branch, detached HEAD (driven)              | allow; the gate does not run; state untouched                                                                                                                  |
  | ticket branch with its `blocked-<N>` marker (driven)     | allow                                                                                                                                                          |
  | gate green (driven)                                      | allow; state removed                                                                                                                                           |
  | gate red, also checks timed out or not run in the budget | block with the report; loop guard (red driven)                                                                                                                 |
  | gate refused: no or invalid config, a base not resolving | block with the refusal; loop guard (missing config driven)                                                                                                     |
  | policy missing or invalid                                | block with its problems; loop guard (invalid driven)                                                                                                           |
  | not in a git work tree                                   | block with git's message; loop guard                                                                                                                           |
  | any other exception in the hook                          | block with `hook stop: internal error: <message>`; loop guard                                                                                                  |
  | stdin empty, not JSON, or not an object                  | read as `{}`: `active` absent                                                                                                                                  |
  | state file unreadable or invalid                         | as no state                                                                                                                                                    |
  | state file cannot be written                             | a stop marked fresh (`active: false`) is blocked, the reason ending with the write error; any other stop is allowed with the error on stderr, so nothing traps |
  | `--harness` missing or unknown (unknown driven)          | usage error, exit 1                                                                                                                                            |
  | the harness kills the hook at its timeout (SIGTERM)      | the running check is killed and the hook ends by the signal without a verdict; the harness decides                                                             |

- Claude Code codec (`--harness claude`): stdin `stop_hook_active` (boolean) is `active`,
  `session_id` (non-empty string) is `session`; block = stdout `{"decision":"block","reason":…}`,
  allow = no output. Source: https://code.claude.com/docs/en/hooks, sections "Stop", "Stop decision
  control", "Common input fields" and the hook `timeout` field, read 2026-11-22 for Claude Code
  2.1.326.
- omp codec (`--harness omp`): the same stdin fields, as the omp extension sends them; block =
  `{"block":true,"reason":…}`, allow = `{"block":false}`, the contract of Stage 0's
  `tools/hooks/stop.mjs --harness omp` that `.omp/hooks/pre/trellis.ts` reads today. Source: omp
  19.1.0 docs `omp://extensions.md` (`session_stop`; "Most dispatched handlers have a 30-second
  budget") and `omp://skills/authoring-extensions.md` (the event's `stop_hook_active`), read
  2026-11-22.

## How to get to it (user POV)

A harness runs the command at its stop hook; nothing in this repo calls it yet (Stage 0's
`tools/hooks/stop.mjs` stays until #25). Claude Code, in `.claude/settings.json`:
`{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"trellis hook stop --harness claude","timeout":180}]}]}}`.
omp: an extension whose `session_stop` handler runs `trellis hook stop --harness omp`
synchronously with stdin `{"stop_hook_active": event.stop_hook_active}` and maps
`{"block":true,"reason":…}` to its return. By hand, from a ticket branch:
`printf '{"stop_hook_active":false}' | node packages/cli/src/bin.ts hook stop --harness claude`.
A user sees nothing on a green gate; on a red one the session continues with the report and the
next step.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs hook-stop`. Each step copies
`fixtures/hook/repo/` (a policy with `branchPrefix` `bot/`; `red.json` with `always-green` and
`always-red`, which prints `red on purpose` with `fix: make it green`; `green.json`;
`changing.json`, whose check prints another random number every run) into a `trellis-verify-*`
temp directory, commits it on `main`, points `refs/remotes/origin/main` at that commit and checks
out `bot/7-probe`. It asserts the whole stdout and the exit code of each call: Claude Code and omp
block the red gate with the same reason (report plus the `blocked-7` next step) and the fresh block
is saved as `{"session":null,"hash":null,"blocks":1}`; a fresh stop and two `stop_hook_active`
continuations, then three stops with `{}`, end in a release with the state file removed;
`changing.json` blocks 8 continuations in a row and releases the 9th; a green gate allows in both
formats and removes the state; the `blocked-7` marker, branch `scratch`, branch `7-probe` under
this repo's own `branchPrefix` (read from its policy; no ticket branch under the fixture's) and a
detached HEAD allow a red gate; `--config nope.json` blocks with the
gate's refusal; a policy without `branchPrefix` blocks with the policy problem; `--harness nope`
exits 1.

## Gotchas

- Harness timeouts must leave room above the gate budget (120 s by default; reading the config and
  listing the changed files come on top): budget + 30 s. Claude Code runs command hooks with a
  600 s default `timeout` (this repo's Stage 0 hook sets 180 s); a hook it times out, or one exiting
  non-zero other than 2, is a non-blocking error and the stop proceeds. omp abandons an async
  handler after 30 s, so the extension must spawn the hook synchronously with its own timeout
  (`.omp/hooks/pre/trellis.ts` gives 180 s). A harness killing the hook earlier lets a red gate
  pass.
- Harness caps differ: Claude Code ends a turn after 8 stop-hook continuations in a row (reset when
  Claude calls a tool; `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`); omp caps advisory
  `{ continue: true, additionalContext }` returns at 8, but a `{ decision: "block", reason }`
  return keeps blocking until the hook allows, so there the Trellis loop guard is the only escape.
  Which return the extension uses is #25's decision.
- Cursor runs the Stop hooks of `.claude/settings.json` too, without `stop_hook_active` and with
  no loop limit for Claude Code hooks (https://cursor.com/docs/hooks, `loop_limit`). With `active`
  absent the guard still releases two continuations without progress and stops at 8 blocks.
  Cursor's and Codex's own codecs are #176.
- Stale state needs a harness that sends no `active`: a stop the harness marks fresh
  (`active: false`, as Claude Code and the omp extension send) always restarts the count. Without
  `active` (Cursor running Claude Code hooks), a turn interrupted after two or more blocks leaves a
  state with a hash, and the next turn's first red stop with the same report is released without a
  block (a different `session_id` would count as a new session; Cursor's stays the same across
  turns). #176's Cursor codec can mark fresh stops from Cursor's `loop_count`.
- `trellis/map-drift` sees committed changes only, so the stop hook flags drift after the commit
  that causes it; the full gate at push and in CI catches the rest. Enough for a stop gate, which
  narrows what an agent can leave behind and is no merge decision.
- Unit tests call `stopHook` with a fake gate runner for the guard's paths and the real `runGate`
  for configs; the SIGTERM row lets the check send SIGTERM to the hook (its parent) instead of
  waiting on a timer.
- A `blocked-<N>` marker outlives the decision it waited for: nothing in the product removes it.
