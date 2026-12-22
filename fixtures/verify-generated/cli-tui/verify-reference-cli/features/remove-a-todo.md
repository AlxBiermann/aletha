---
covers:
  - todo.mjs
  - store.mjs
last_verified: 2026-12-22
status: verified
---

# Remove a todo

## Sub-features

- `todo rm <number>` asks before it removes, and the question names the todo.
- `n` keeps the todo: it says `kept`, ends with exit 1, and the file is unchanged.
- Enter alone keeps it in the same way.
- `y` removes that todo only, says which one, and ends with exit 0.
- After a removal the list numbers the remaining todos anew.
- A number that is not in the list, or no number, is refused with exit 2 and without a question.

## How to get to it (user POV)

`todo list` shows the numbers. `todo rm 2` asks `remove "Walk dog"? [y/N]`; type the answer and
press Enter.

## Driving it with aletha verify

`aletha verify drive remove-a-todo` adds three todos, tries the numbers `4`, `0` and `milk` and no number at all, then
runs `todo rm 2` in a terminal three times and answers `n`, Enter alone and `y`. After each it asserts
the exit code, the message on the screen and the exact content of the todo file.

## Gotchas

- Keeping a todo ends with exit 1, not 0: a script that chains `todo rm` sees a failure.
- Any answer but `y` and `yes` (in either case) keeps the todo. Of the accepted ones the driver types
  only `y`.
- When the input ends before an answer (`todo rm 1 </dev/null`), the todo is kept and `kept` stands on
  the row of the question. In a terminal it has its own row.
