---
covers:
  - "app/reference-app.jsx"
  - "app/page.jsx"
  - "app/layout.jsx"
last_verified: 2026-11-25
status: verified
---

# Todos

## Sub-features

- The region "Todos" holds the field "New todo", the button "Add" and a list that starts empty.
- A text is added to the end of the list with the button or with Enter in the field, and the
  field is emptied.
- Adding without a text, or with spaces only, adds nothing and shows the message
  "Enter a todo first"; the next todo that is added removes the message.
- The todos live in the page only: a newly loaded page starts with an empty list.

## How to get to it (user POV)

Open the app's address. Below the counter is the heading "Todos" with the field "New todo" and the
button "Add"; added todos appear under the form.

## Driving it with aletha verify

`aletha verify drive todos` opens the page and asserts the empty list. It clicks "Add" on the empty
field, then with spaces only, and asserts each time the message and that no list item exists. It
fills "Buy milk" and presses Enter and asserts the one list item and that the message is gone. It
clicks "Add" again without typing and asserts the message and still one item, which shows that
the field was emptied. It fills "Walk the dog", clicks "Add" and asserts that the message is gone
and that the list holds exactly "Buy milk", then "Walk the dog", read from the list items of the
snapshot. It saves the screenshot `todos.png` and asserts that the console holds no error. Last it
opens the address anew and asserts an empty list without the message.

## Gotchas

- Every page ends with an empty `alert` of Next.js itself (the route announcer). The form's
  message is a second `alert` inside the region "Todos": assert its text, never that an `alert`
  exists or is gone.
- An empty list prints as `- list` without a list item; the first todo makes it
  `- listitem …: Buy milk`.
- `fill` leaves the focus in the field, so `press Enter` right after it submits the form.
- The field's line in a snapshot showed no content with spaces in it. That the field is empty
  after a todo was added shows in what the next click on "Add" does, not in the snapshot.
