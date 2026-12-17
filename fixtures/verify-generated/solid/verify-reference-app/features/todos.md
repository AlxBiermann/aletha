---
covers:
  - src/App.jsx
  - src/index.jsx
last_verified: 2026-12-17
status: verified
---

# Todos

## Sub-features

- The list and the New todo field start empty, with no error.
- Add rejects an empty entry with “Enter a todo first” and adds no row.
- Adding a task clears the error and the field and puts the task in the list.
- Enter appends another task after the first and clears the field.
- Reloading clears the list.

## How to get to it (user POV)

Under Todos, click Add before typing. Then fill New todo and click Add. Type a second task and
press Enter instead of clicking Add.

## Driving it with aletha verify

`aletha verify drive todos` submits the empty form, recovers with a task, submits another by
keyboard and reloads. It checks the alert, the empty field and the exact list rows in order.

## Gotchas

Typed text can appear in the textbox before submission. Only list items count as saved rows.
Snapshots collapse whitespace; the displayed text cannot prove how the app trims it.
