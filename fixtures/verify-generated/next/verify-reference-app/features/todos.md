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

- The region "Todos" holds the field "New todo", the button "Add" and a list that is empty on a
  page that was just opened.
- A text typed into the field is added to the end of the list with Enter or with the button, and
  the field is emptied.
- Adding with an empty field, or with spaces only, adds nothing and shows the message
  "Enter a todo first"; the next todo that is added removes the message.

## How to get to it (user POV)

Open the app's address. Below the counter is the heading "Todos" with the field "New todo" and the
button "Add"; added todos appear under the form.

## Driving it with aletha verify

`aletha verify drive todos` opens the page. After every step it reads the list items and the
field's text from the snapshot and compares them exactly. It asserts the empty list and field,
clicks "Add" and asserts the message and no item. It fills "Buy milk" and asserts the text in the
field and still no item, presses Enter and asserts the one item, an empty field and that the
message is gone. It fills three spaces, clicks "Add" and asserts that the message is back and the
list unchanged. It fills "Walk the dog", clicks "Add" and asserts "Buy milk", then "Walk the dog",
an empty field and no message. It saves the screenshot `todos.png` and asserts that the console
holds no error.

## Gotchas

- Every page ends with an empty `alert` of Next.js itself (the route announcer). The form's
  message is a second `alert` inside the region "Todos": assert its text, never that an `alert`
  exists or is gone.
- An empty list prints as `- list` without a list item. A filled field prints its text after the
  ref (`- textbox "New todo" [ref=e8]: Buy milk`), so `includes: ["Buy milk"]` already holds
  before the todo is added: the driver compares the list items instead.
- A field that holds only spaces prints like an empty one.
- `fill` leaves the focus in the field, so `press Enter` right after it submits the form.
- The todos are kept in the page only, so a reloaded page has an empty list. No driver asserts
  that: no action loads a page again, and a second `open` starts an empty browser.
