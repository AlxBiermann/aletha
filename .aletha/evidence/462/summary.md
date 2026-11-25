## Summary

`aletha init` has to tell each harness to call `aletha hook stop` when a session ends, without destroying hooks a repo already has. This PR adds the pure part: `planStopHook` in `@aletha/core` takes the harness, the command line that runs the CLI, and the hook file's present text, and returns the file's path and its new text, or refuses. Nothing is read or written on disk yet and no command changes for a user: the wiring slice of #24 calls the planner and writes the file.

## Changes

- `planStopHook({ harness, cli, existing })` plans `.claude/settings.json`, `.cursor/hooks.json`, `.codex/hooks.json` and `.omp/hooks/pre/aletha.ts`; the wired command is `<cli> hook stop --harness <harness>` with a limit of 180 seconds (the gate's default budget plus 60).
- An existing JSON file keeps every other key, event, group and hook, in its order; the Aletha entry goes to the end of the stop list, after a stop hook that calls something else.
- A file that already holds the entry comes back byte for byte, so a second run changes nothing; an entry from an earlier run with another command line gets the new command, and the timeout unless it is already 180 or more.
- A file that changes is written again as two-space JSON: its indentation and blank lines do not stay. A file with comments is no JSON and is refused.
- Text that is no JSON, JSON that is no object, a `hooks` or stop list of another type, a blank or multi-line `cli`, and an unknown harness name throw `InitHookError` with the file and the fix; nothing is overwritten.
- The omp file is Aletha's own module: it is written whole, whatever was there. It runs the command through the shell, turns a block into a continuation, and holds a fresh stop when the command gives no verdict.
- New section `docs/architecture/init-hooks.md`: file and entry per harness with what was read on each page on 2026-11-25, the merge rules, and what no test shows.

## After merge

none

## Risks and deviations

- Cursor's entry has a `timeout` (180), unlike the ticket's table (`{ "command": … }` only): Cursor's page documents a per-hook `timeout` in seconds, and the ticket says the page wins and a harness with a per-hook timeout gets one.
- The repo holds no page for omp's extension API. The omp module uses only the calls this repo's own `.omp/hooks/pre/aletha.ts` uses; its file location and API are proven by that module, not by a document.
- Rewriting a changed JSON file through `JSON.parse` and `JSON.stringify` is not byte-preserving: besides layout, a number is written as JavaScript reads and prints it (`1.0` becomes `1`, a whole number beyond 2^53 loses digits, `1e400` becomes `null`), keys that are whole numbers move to the front of their object, and of a key written twice the last one wins. A byte-preserving text splice was not built.
- Planning omp for this repository would replace its hand-written `.omp/hooks/pre/aletha.ts`, which also holds the command guard. The ticket decides that the file is Aletha's own; the wiring slice has to warn before it writes.
- The planned timeout is 180 seconds. A repo whose `.aletha/gate.json` sets a larger budget needs a larger timeout by hand: the planner does not read the gate config. Deviation from the ticket's "same timeout" rule, after the review: a later run keeps a timeout of 180 or more in a JSON file instead of resetting it; the omp module is written whole and loses a hand edit.
- Cursor: the entry does not set `failClosed`, so a hook that crashes or times out lets the session end; and Cursor's page says the last `followup_message` of all stop hooks wins, so another stop hook that also sends one can replace Aletha's block.
- An earlier entry is recognised by its command's end (` hook stop --harness <name>`): a compound command with that end is replaced whole, and one with anything after the harness name gets a second entry beside it.
- `STOP_HOOK_HARNESSES` in core repeats `HARNESSES` of `packages/cli/src/hook/codecs.ts`; no test ties the two lists, because the hook module does not export its list and its files are outside this ticket's Scope. The new CLI test runs the real `--harness` option with each of core's four names, so a name missing in the codecs fails; a name added to the codecs alone goes unnoticed.
- `packages/cli/src/init/hooks-plan.test.ts` also loads the planned omp module and calls its handler with a stand-in for omp's API, beyond the ticket's "run the command line".

## Untested until merge

- No harness runs in the tests or in CI: that Claude Code, Cursor and Codex find the file at its path, accept its schema, run the command in the repo's directory and honour the timeout rests on their pages as read on 2026-11-25. Codex runs a project hook only after the user trusted it.
- That omp loads the planned module rests on this repo's own module, which is live here.
- The tests ran on macOS only; the Linux runner would show whether the shell-run command lines and the dynamic import of the planned module from the temp directory behave the same there.
