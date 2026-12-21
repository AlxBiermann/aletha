---
covers:
  - src/App.jsx
  - src/main.jsx
  - index.html
last_verified: 2026-12-21
status: verified
---

# Todos

## Sub-features

- The list is empty on a fresh page.
- A todo typed into "New todo" is added with the "Add" button.
- A todo is added with the Enter key in the field.
- A new todo goes to the end of the list; the ones before it stay as they are.
- The field is empty again after a todo was added.
- Submitting an empty field adds nothing and shows the alert "Enter a todo first".
- Submitting a field that holds only blanks does the same.
- The alert goes away when a todo is added.

## How to get to it (user POV)

Open the app. The section "Todos" holds the field "New todo", the button "Add" and, below them, the
list. Type a todo, then click "Add" or press Enter.

## Driving it with aletha verify

`aletha verify drive todos` adds "Buy milk" with the button, submits the empty field, adds
"Call Ada" with Enter and submits a field of blanks. After every submit it compares the whole list,
row by row, with what must be there, and asserts that the alert is shown or gone; after each add it
asserts that the field is empty. It ends with the list "Buy milk", "Call Ada", the alert shown and
no error in the console, and saves the screenshots `todos-added` and `todos-refused`.

## Gotchas

- The app also trims blanks around a todo. No snapshot shows that, since a snapshot prints every
  text trimmed, so it is no sub-feature here and nothing proves it.
- The text in the field is part of the snapshot like the rows are: finding "Buy milk" anywhere in it
  does not show that the todo was added. The driver reads the rows of the list with `texts`.
- The alert stays until the next todo is added, so the driver adds one between the two refused
  submits; otherwise the second one would find the alert of the first.
- The list lives in the page's memory only: a reload empties it. A todo cannot be removed or ticked
  off; the app has no control for either.
