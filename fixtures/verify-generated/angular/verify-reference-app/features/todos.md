---
covers:
  - src/app/app.component.html
  - src/app/todos.component.ts
last_verified: 2026-12-17
status: verified
---

# Todos

## Sub-features

- The list starts empty with no warning.
- Submitting only spaces raises an alert without adding a row.
- Adding a task clears the field and the alert.
- Enter appends another task after the first.
- Reloading clears the list.

## How to get to it (user POV)

Under Todos, type into New todo and click Add or press Enter.

## Driving it with aletha verify

`aletha verify drive todos` tries spaces, adds two different tasks and checks the rows in order,
then reloads and checks that no rows remain.

## Gotchas

A snapshot includes text still in the input. Compare list items rather than searching the whole
page for a task. Snapshots collapse whitespace, so they cannot show how a saved task was trimmed.
