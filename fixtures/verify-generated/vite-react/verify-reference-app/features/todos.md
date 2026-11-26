---
covers:
  - src/App.jsx
  - src/main.jsx
last_verified: 2026-11-26
status: verified
---

# Todos

## Sub-features

- On a fresh page the todo list is empty and no alert is shown.
- Submitting the empty field (button `Add`) adds nothing and shows the alert `Enter a todo first`.
- Submitting a field that holds only blanks adds nothing and shows the same alert.
- Typing a todo into `New todo` and pressing `Enter` adds it to the list, empties the field and
  removes the alert.
- Typing a todo and clicking `Add` adds it below the earlier ones: the list keeps the order of
  adding.

## How to get to it (user POV)

Open the app's address. Below the counter is the region "Todos" with a heading "Todos", a field
labelled `New todo`, a button `Add` and the list of todos under them.

## Driving it with aletha verify

`drivers/todos.mjs` opens the app and asserts the list holds no item and no alert is there. It
clicks `Add` with the field empty and asserts the alert `Enter a todo first` and still no item;
reloads to clear the alert, fills the field with three blanks, clicks `Add` and asserts the alert
again and no item. Then it fills `Buy milk`, presses `Enter`, and asserts that the only list item
is `Buy milk`, that the field `New todo` is empty and that the alert is gone. It fills `Walk dog`,
clicks `Add`, and asserts the list items are exactly `Buy milk`, `Walk dog` in that order (read
from the snapshot's `listitem` lines, not with `includes`). It saves the screenshot `todos-two`
and asserts the console has no error.

## Gotchas

- `includes` cannot tell a list item from the text in the field: the snapshot prints the field's
  content too (`textbox "New todo" [ref=e9]: Buy milk`). The driver reads the `listitem` lines and
  the `textbox "New todo"` line out of the snapshot instead.
- The alert stays on screen until a todo is added; to assert that blanks raise it on their own,
  the driver reloads first (the list and the alert live in React state, so a reload clears both).
- The app trims what was typed before it adds it, but a snapshot prints every text trimmed, so
  that trimming is not driven.
- Todos are not stored anywhere: a reload empties the list. That is how the app is written, not a
  fault the driver checks.
