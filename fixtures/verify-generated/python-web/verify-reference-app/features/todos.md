---
covers:
  - reference_app/static/index.html
  - reference_app/static/app.js
  - reference_app/web.py
last_verified: 2026-12-19
status: verified
---

# Todos

## Sub-features

- The todo list starts empty, without an alert.
- Submitting a todo that is only blanks adds nothing and shows the alert "Enter a todo first".
- Submitting an empty field adds nothing and shows the alert "Enter a todo first".
- A named todo is added with the button `Add`, or with Enter in the field; the field is emptied
  and the alert is hidden again.
- Todos are listed in the order they were added.

## How to get to it (user POV)

Open the app's address. The section "Todos" holds the field "New todo", the button `Add` and the
list below them.

## Driving it with aletha verify

The driver opens `app.url` and reads the list items and the text of the field "New todo" out of
each snapshot. It asserts the empty start without the alert; fills three blanks, clicks `Add` and
asserts the alert and an empty list; adds "Buy milk" with `Add` and asserts the list
`["Buy milk"]`, an empty field and no alert; clicks `Add` on the empty field and asserts the
alert with the list unchanged; adds "Walk the dog" with Enter and asserts the list
`["Buy milk", "Walk the dog"]` in that order, an empty field and no alert. It takes the
screenshot `todos-added` and asserts no console error.

## Gotchas

- The alert is a `<p role="alert" hidden>`: hidden, it is not in the snapshot at all, so its
  absence is asserted with `excludes` on its text.
- A snapshot trims the text of the field and folds its blanks, so it cannot show that the app
  trims a todo before adding it ("  Buy milk  " is listed as "Buy milk" either way); that is no
  sub-feature here. After the blank submission the field still holds the three blanks, which the
  snapshot prints as an empty field.
- The todos live only in the page's memory: a reload empties the list. Nothing is sent to the
  server, so there is no side effect to check beside the page.
- The driver types plain words: a text with a colon followed by a blank is quoted by the
  snapshot and would not compare.
