## Summary

Inside an agent session started with `node tools/identity/agent-session.mjs`, the gate's test check
failed on two ticket-tool tests, and with it the stop hook and `ship`. Those tests built their stub
GitHub App from the test process's own environment, which in a session already carries the App's
git settings and the bot as author, so their exact expectations no longer matched. This PR changes
tests only: the stub App now starts from an explicit environment without the session's variables.
No production code changes; #130 needs this before sessions start through the launcher.

## Changes

- The ticket tools' identity tests pass both in an ordinary shell and inside a launcher session;
  what they prove is unchanged.
- A new test plants every variable the launcher sets except `PATH` and checks that the stub App's
  commit and push still start from none of them, so an ordinary `pnpm gate` run catches a relapse.
- The stub `git` in those tests now also records `GH_CONFIG_DIR` and `TRELLIS_*` variables, so the
  new test sees all of them (the reviewer's finding).
- The mistake is recorded as correction class `test-inherits-ambient-env` in
  `.trellis/corrections.jsonl`, without an enforcing rule yet.

## After merge

none

## Risks and deviations

- I tightened the ticket's proof criteria before `start`: the first P1 passed `originUrls`, which
  the launcher's `sessionEnv` does not take (it takes `headerUrls`), so it crashed before any test
  ran; it also ran only part of the test suite. P1 now runs the gate's whole test check, and P3 was
  added for the new guard test.
- The proof builds the session environment with `sessionEnv` and a fake home and token source; no
  real launcher session was started and no token was minted. The real launcher first runs the gate
  at the #130 cutover.
- Production code was checked and needed no change: the App's git settings are already appended
  after the ones a session declares.

## Untested until merge

none
