---
covers:
  - app/reference-app.jsx
  - app/page.jsx
last_verified: 2026-11-26
status: verified
---

## Sub-features

- The list starts empty.
- Submitting the form with an empty field shows the alert "Enter a todo first" and adds nothing.
- A field that holds only blanks is refused the same way: the alert, and nothing added.
- A todo typed into "New todo" and added with the "Add" button is listed, and the field is
  emptied.
- A successful add removes the alert "Enter a todo first".
- Pressing Enter in the field adds the todo too.
- Todos are listed in the order they were added.

## How to get to it (user POV)

Open the app's address. Under the heading "Todos" there is a field labelled "New todo", an "Add"
button and, below them, the list.

## Driving it with aletha verify

The driver opens the page and asserts an empty list without the alert. It clicks "Add" with the
empty field and asserts the alert and no list item; adds "Buy milk" with "Add" and asserts the
item, the empty field and that the alert is gone; fills only blanks, clicks "Add" and asserts the
alert again with still one item; fills "Walk the dog" and presses Enter, asserts the alert is gone,
and reads the list items out of the snapshot to compare them with `Buy milk`, `Walk the dog` in
that order. Last it asserts that the console logged no error.

## Gotchas

- Every page of the Next.js App Router ends its snapshot with an empty `alert` (the route
  announcer). Never assert an `alert` as such: assert the text `Enter a todo first`, and its
  absence with `excludes` on that text.
- The app trims what was typed before adding it, but a snapshot prints every text trimmed anyway:
  no driver can show the trimming, so it is no sub-feature here.
- The list is kept only in memory and is empty again after a reload; nothing promises otherwise,
  so it is not driven.
- `includes: ["Buy milk"]` would hold as soon as the text is in the field; the driver asserts the
  list item line (`listitem [ref=…]: Buy milk`) through its regular expression instead.
