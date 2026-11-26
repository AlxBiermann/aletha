---
covers:
  - src/App.jsx
  - src/main.jsx
last_verified: 2026-11-26
status: verified
---

## Sub-features

- A fresh page shows the "Todos" section with the field "New todo", the button "Add" and no todos.
- Adding with the field empty adds nothing and shows the alert "Enter a todo first".
- Adding a field that holds only blanks is refused the same way.
- A todo is added with the "Add" button and, as well, by pressing Enter in the field.
- Todos are listed in the order they were added.
- After a todo was added the field is empty and the alert is gone.

## How to get to it (user POV)

Open the app's page: below the counter is the section "Todos" with a "New todo" field and an
"Add" button. Type a todo, then click "Add" or press Enter; it appears in the list below.

## Driving it with aletha verify

`aletha verify drive todos` opens the page and asserts the empty section (no `listitem`, no
alert). It clicks "Add" with the field empty and asserts the alert text and still no `listitem`,
fills three blanks, clicks "Add" and asserts the same. It fills "Buy milk", clicks "Add" and
asserts that the list holds exactly `["Buy milk"]`, the alert is gone and the field's line has no
text; then fills "Walk the dog", presses Enter and asserts that the list holds exactly
`["Buy milk", "Walk the dog"]` in that order and the field is empty again. It reads the order and
the field from the snapshot's lines (`- listitem [ref=…]: <text>`, `- textbox "New todo" [ref=…]`),
takes the screenshot `todos-two` and asserts that the console logged no error.

## Gotchas

- The todos live only in the page's memory: a reload or a new `open` starts with an empty list.
- The app trims what is typed before it adds it, but a snapshot prints every text trimmed anyway,
  so no driver can show the trimming; it is no sub-feature. Type plain words.
- `includes: ["Buy milk"]` would hold as soon as the text is in the field, before anything is
  added; the driver therefore compares the `listitem` lines, and checks the field's own line.
- Each todo's key is its index, so two equal todos are both listed; nothing removes a todo.
