---
covers:
  - app/reference-app.jsx
  - app/page.jsx
  - app/layout.jsx
last_verified: 2026-11-26
status: verified
---

# Todos

## Sub-features

- The list starts empty, without an error.
- Adding with an empty field is refused with the alert `Enter a todo first`, and nothing is listed.
- A todo typed into "New todo" is added with `Enter`; it is listed, the error is gone and the field is empty again.
- A todo of only blanks is refused with the same alert, and the list stays as it was.
- A todo is also added with the `Add` button, and the list shows the todos in the order they were added.

## How to get to it (user POV)

Open the app's address. The section "Todos" holds the field "New todo", the button "Add" and the
list below them.

## Driving it with aletha verify

`aletha verify drive todos` opens the page and asserts the empty list without the alert; clicks
`Add` and asserts the alert and the empty list; fills `Buy milk`, presses `Enter` and asserts the
one list item, the alert gone and the field empty; fills three blanks, presses `Enter` and asserts
the alert with the list unchanged; fills `Walk the dog`, clicks `Add` and asserts the list items
`Buy milk`, `Walk the dog` in that order, read from the snapshot's `listitem` lines, and the field
empty. It saves the screenshot `todos.png` and ends with `console error` at `Errors: 0`.

## Gotchas

- Every page holds the route announcer, an empty `alert` at the end of the snapshot; the driver
  asserts the text `Enter a todo first`, never that an alert is there.
- The todos live in the page's memory: a reload empties the list. The driver does not drive that.
- The app trims what is typed before it adds it; a snapshot prints every text trimmed, so the
  driver cannot show that, and only asserts that blanks alone are refused.
