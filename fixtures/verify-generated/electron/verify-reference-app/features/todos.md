---
covers:
  - index.html
  - renderer.js
last_verified: 2026-12-21
status: verified
---

# Todos

## Sub-features

- A fresh start shows an empty list and no alert.
- `Enter` in the field `New todo` adds its text to the list.
- The button `Add` does the same, and a new todo goes to the end of the list.
- Adding a todo empties the field.
- Blanks around a todo are not added with it.
- Adding with an empty field, or with only blanks in it, adds nothing and shows the alert
  `Enter a todo first`.
- The next todo that is added takes the alert away.
- The list is not kept: when the page loads again it is empty.

## How to get to it (user POV)

Start the app. The section `Todos` is in the middle of its one window: a field `New todo` with the
button `Add`, and the list below them.

## Driving it with aletha verify

The driver attaches to the running app and compares, after every step, the whole list, the text of
the field and the alert with what must be there. The steps: `Add` with an empty field, `Buy milk`
with `Enter`, `Add` with only blanks, `Walk dog` with blanks around it and `Add`, a reload. It
saves the screenshots `todos-alert` and `todos-list` and asserts that the console holds no error.

## Gotchas

- The alert is on screen from the moment it is raised until a todo is added. The driver raises it
  the second time only after a todo took it away, or that check would prove nothing.
- A snapshot trims every text, so it cannot show that the app trims a todo. The driver looks for
  the row with `xpath=//li[text()="Walk dog"]`, which compares the text as the page holds it: a
  row that kept its blanks does not match, and the call fails.
- A text typed into the field is in the snapshot before it is added, so `includes` alone proves no
  row. `texts(ctx, out, "listitem")` of `app.mjs` reads only the rows.
- After blanks were refused they are still in the field; the snapshot prints it as empty. The map
  makes no promise about them.
