---
covers:
  - src/App.vue
  - src/TodoList.vue
last_verified: 2026-12-17
status: verified
---

# Todos

## Sub-features

- The list starts empty, with no error.
- An empty or all-space submission shows “Enter a todo first” without adding a row.
- A valid submission clears the error and the input.
- Add and Enter both append a row, preserving earlier rows in order.
- Reloading clears the list.

## How to get to it (user POV)

Under Todos, type into New todo and click Add, or press Enter in the field.
An invalid submission shows a message between the form and the list.

## Driving it with aletha verify

`aletha verify drive todos` tries an empty submission, adds Buy bread with Add, submits
spaces and then adds Make soup with Enter. It compares the list after each submission,
checks error recovery and the empty field, then reloads and checks the empty list.

## Gotchas

Typed text appears in the textbox before submission. Compare list items rather than
looking for the text anywhere. Snapshots collapse whitespace, so the spaces-only case
checks rejection, not the exact spacing of a displayed row.
