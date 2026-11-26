---
covers:
  - renderer.js
  - index.html
last_verified: 2026-11-26
status: verified
---

# Todos

## Sub-features

- The list starts empty, without an alert.
- `Add` with an empty field adds nothing and shows the alert `Enter a todo first`.
- A todo typed into `New todo` is added to the list with `Enter` or with the `Add` button.
- Adding a todo empties the field and hides the alert.
- Todos are listed in the order they were added.

## How to get to it (user POV)

The section `Todos` in the app's window: a field labelled `New todo`, the button `Add` and the list
below them. A user types a todo, presses `Enter` or clicks `Add`, and the todo appears in the list.

## Driving it with aletha verify

`drivers/todos.mjs` attaches to the app and asserts the empty list without an alert. It clicks
`Add` on the empty field and asserts the alert `Enter a todo first` with the list still empty. It
fills `Buy milk` and presses `Enter`, and asserts that the list holds exactly `Buy milk`, the alert
is gone and the field is empty; then fills `Call the plumber` and clicks `Add`, and asserts the
list `Buy milk`, `Call the plumber` in that order with the field empty. The items are read from the
snapshot's `listitem` lines, not with `includes`, because a filled field prints its text too. It
saves the screenshot `todos-added` and asserts `console error` with `Errors: 0`.

## Gotchas

- The alert is a `<p role="alert">` that is `hidden` until the first empty submit, so it is absent
  from the snapshot at the start; the driver asserts its absence before it provokes it.
- The app trims what was typed (`input.value.trim()`), and a field of blanks counts as empty. No
  snapshot shows the trimming (it prints every text trimmed), so it is not a sub-feature here.
- The list lives only in the page: a reload or a new start of the app empties it.
