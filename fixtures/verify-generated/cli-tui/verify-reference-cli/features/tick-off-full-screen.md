---
covers:
  - ui.mjs
  - todo.mjs
  - store.mjs
last_verified: 2026-12-22
status: verified
---

# Tick off todos in the full-screen view

## Sub-features

- `todo ui` fills the terminal with the list, the first todo selected (`>`), and a row of help.
- On an empty list it says `No todos yet`.
- The up and down arrows move the selection and stop at the first and the last todo.
- Space ticks the selected todo off (`[x]`) and, pressed again, opens it again; each is stored at once.
- A list longer than the terminal scrolls so that the selected todo stays visible.
- A row wider than the terminal is cut and ends in `…`; resizing the terminal redraws the view.
- `q` leaves with exit 0, Ctrl-C with exit 130; both give the terminal back, ready for the next command.
- What was ticked off is still ticked off in `todo list` and when the view opens again.

## How to get to it (user POV)

`todo ui` in a terminal. The last row names the keys: `up/down move, space toggles, q leaves`.

## Driving it with aletha verify

`aletha verify drive tick-off-full-screen` opens the view on an empty list, adds three todos with
`todo add`, opens it again and presses the keys a user presses. It asserts the rows on the screen
after each key, the exact content of the todo file after each Space while the view is still open, the
rows after a resize to 20x6 and back to 80x24, and after `q` and Ctrl-C the exit code, that the view is
gone and that a line typed into the same terminal is shown and arrives.

## Gotchas

- A key that changes nothing (up on the first todo) leaves nothing to wait for. The driver presses
  the opposite key after it and waits for the row that only a stopped selection reaches.
- The view runs inside a small `sh -c` that prints `left with <code>` and then reads a line; wait for
  that text before typing, or the view may still take the keys.
- Node resets the terminal's raw mode when it exits, so the drive still passes without the
  `setRawMode(false)` in `ui.mjs`: the user's terminal works either way. Without the escape sequence that
  leaves the view it fails.
- The help row says nothing of Ctrl-C.
