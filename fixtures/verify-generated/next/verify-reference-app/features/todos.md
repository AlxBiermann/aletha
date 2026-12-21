---
covers:
  - app/reference-app.jsx
  - app/page.jsx
  - app/layout.jsx
last_verified: 2026-12-21
status: verified
---

# Todos

## Sub-features

- The list starts empty.
- A todo is added with the button "Add" or with Enter, and is listed after the ones before it.
- The field is empty again after a todo was added.
- Blanks around a todo's text are dropped.
- An empty text, or one of blanks only, is refused with "Enter a todo first", and the list stays as
  it was.
- The refusal goes away when a todo is added.
- The list starts over empty when the page is loaded again.

## How to get to it (user POV)

Open the app's address. The section "Todos" holds the field "New todo", the button "Add" and the
list below them.

## Driving it with aletha verify

`aletha verify drive todos` compares the whole list, in order, after every step: empty at first,
still empty after "Add" with an empty field, `Buy milk` after the button, unchanged after blanks and
Enter, `Buy milk` and `Call home` after Enter, empty after a reload. With each it asserts whether
the refusal is shown, and after each added todo that the field is empty. It saves the screenshots
`todos-refused` and `todos-added` and asserts at the end that the console holds no error.

## Gotchas

- A snapshot prints every text trimmed, so it cannot show that the blanks were dropped. The driver
  asks for a list item by XPath, `xpath=//li[text()="Call home"]`, which compares the text as it
  is; the call fails when no item matches. The `display` it prints does not matter.
- Every page holds an empty `alert` at the end of its snapshot (Next.js's route announcer). Assert
  the refusal by its text, never by the role `alert`.
- After a refusal the field keeps what was typed, blanks included. `fill` replaces it.
- Todos live only in the page's memory: there is no file or request to check beside the page.
