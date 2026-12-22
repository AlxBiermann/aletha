---
covers:
  - "fixtures/reference/cli-tui/**"
last_verified: 2026-12-22
status: verified
---

# reference-cli-tui

## Sub-features

- `fixtures/reference/cli-tui/` is the `Aletha reference CLI`, a todo list on Node builtins alone.
  `todo add <text>` prints `added <n>: <text>`, `todo list` prints `1. [ ] <text>` per todo.
- An empty text exits 2 with `the text of a todo must not be empty` and stores nothing.
- `todo rm <number>` asks `remove "<text>"? [y/N]`: `y` removes it and exits 0, anything else prints `kept`
  and exits 1.
- `todo ui` shows the list full-screen: the arrow keys move `>`, the space bar toggles `[x]` and stores it at
  once, a row that is too long ends with `…`, the view follows a resize, `q` leaves with exit 0 and Ctrl-C with
  130, both giving the terminal back.
- `TODO_FILE` names the JSON file that holds the todos; without it the command exits 2 naming the variable.

## How to get to it (user POV)

In `fixtures/reference/cli-tui`, run `TODO_FILE=/tmp/todos.json node todo.mjs add "Buy milk"`, then
`… list`, `… rm 1` and `… ui`. There is nothing to install or build. `node smoke.mjs` does the same through
piped input and ends with `smoke ok: cli-tui`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs reference-cli-tui`. In a temp copy it runs the command
with `aletha drive tty` and asserts: three todos added and an empty one refused, compared with the file; the
prompt answered `n` and `y`; the view after a move, a toggle and a resize to 20x8; the toggled todo in a new
start; and, after Ctrl-C, exit code 130 in a shell whose terminal still echoes and reads a line.

## Gotchas

- The full-screen view leaves nothing on the screen: assert it before `q`, and the file after.
- Piped input arrives in one piece, so `ui` takes several keys from one chunk.
