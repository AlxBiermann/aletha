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

- A fresh page shows an empty list and no alert.
- Submitting the empty field shows the alert "Enter a todo first" and adds nothing.
- Submitting a field that holds only blanks shows the same alert and adds nothing.
- Pressing Enter in the field adds what was typed to the list, empties the field and hides the
  alert.
- The button "Add" adds a todo the same way, after the todos already listed.

## How to get to it (user POV)

Open the app's start page. Under the heading "Todos" there is a field "New todo" with a button
"Add" and, below them, the list of todos added so far.

## Driving it with aletha verify

The driver opens the start page and asserts an empty list without the alert. It clicks "Add" on
the empty field and asserts the alert and an empty list; fills "Buy milk", presses Enter and
asserts the list is exactly `Buy milk`, the field is empty and the alert gone; fills three blanks,
clicks "Add" and asserts the alert and an unchanged list; fills "Walk the dog", clicks "Add" and
asserts the list is exactly `Buy milk`, `Walk the dog` in that order, with the field empty and
the alert gone. It saves the screenshot `todos` and asserts the console holds no error.

## Gotchas

- The list and the field are compared from the snapshot's `listitem` and `textbox "New todo"`
  lines, not with `includes`: a typed text shows on the textbox's line before it is added, and
  `includes` cannot tell the order of two rows. A `listitem` without text is read as `""`.
- The alert is a `<p role="alert" hidden>`; while hidden it is absent from the snapshot, so its
  text "Enter a todo first" is asserted with `includes` and `excludes`.
- The app trims what was typed before it adds it, but a snapshot prints every text trimmed, so
  no driver can show the trimming; it is no sub-feature. For the same reason the field is checked
  for emptiness only after a todo was added: after the blank submit it still holds the three
  blanks, which the snapshot prints as no text.
- Todos live only in the page's memory and are gone after a reload; the app promises nothing
  about that, and the driver does not drive it.
