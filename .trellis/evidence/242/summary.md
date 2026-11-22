## Summary

When `trellis hook stop` holds a session on a red gate, the last line of its message used to be a fixed hint that names the marker file `.trellis/.cache/blocked-<N>`. A repo can now put its own next step there: the gate config `.trellis/gate.json` takes an optional `stop.next`, and every `{issue}` in it becomes the ticket's number. This is the first step for this repo's stop hooks to call the product (#25, #246), which will set `stop.next` to the wording Stage 0 prints today (`node tools/ticket.mjs ship` and `node tools/ticket.mjs block <N> "<question>"`). Configs without the key behave and print exactly as before.

## Changes

- `.trellis/gate.json` accepts `"stop": { "next": "<text>" }`; `trellis gate run` checks it and otherwise ignores it.
- The text must be one line, not blank, without a NUL byte, and may contain no placeholder except `{issue}`; anything else is refused with its key path, for example `stop.next: must not be blank` or `stop.next: unknown placeholder {pr}; only {issue} is replaced`.
- `trellis hook stop` ends the reason of a blocked stop on a ticket branch with that text for Claude Code, omp, Cursor and Codex, for a red gate and for a gate refusal of a valid config.
- The text is printed, never run or passed to a shell; the number is inserted literally, and the report above it is still cut to 60 lines.
- A missing or invalid config keeps today's next step after the refusal, so a broken `stop.next` cannot hide the problem.

## After merge

none

## Risks and deviations

- I tightened the ticket before `start`: one line only, unknown placeholders refused, the text never run, and the matching test cases; I also removed `.trellis/baseline.json` from Scope (agreed with the orchestrator) because it holds nothing this ticket could lower.
- Decided without asking: a gate refusal that is not about the config (for example a `--base` that does not resolve) also ends with `stop.next`, since the config is valid then. Braces around anything other than a name (such as a JSON example) stay plain text.
- The hook reads the config once more before the checks run to find `stop.next`; the gate runner itself is unchanged.

## Untested until merge

none
