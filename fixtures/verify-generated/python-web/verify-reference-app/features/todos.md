---
covers:
  - reference_app/static/index.html
  - reference_app/static/app.js
  - reference_app/static/styles.css
  - reference_app/web.py
last_verified: 2026-12-21
status: verified
---

# Todos

## Sub-features

- The list is empty when the page opens, and no message shows.
- "Add" puts the text of the field "New todo" at the end of the list and empties the field.
- Enter in the field does the same.
- An empty field, or one with blanks only, adds nothing and shows the message "Enter a todo first".
- The next todo that is added takes the message away.
- The todos are not stored: after a reload of the page the list is empty again.

## How to get to it (user POV)

Open the app's start page. The section "Todos" is below the counter: a field "New todo", a button
"Add" and, once there are any, the todos below them.

## Driving it with aletha verify

The driver adds "Buy milk" with the button and "Walk the dog" with Enter, and between them submits
the empty field. Later it submits a field of blanks. After each step it reads every list item, the
field and the alert from the snapshot and compares them with the exact list expected, so an item
too many or in the wrong order fails. It then reloads the page and asserts the empty list. It
saves the screenshots `todos-refused` and `todos-listed`.

## Gotchas

- The snapshot prints the field's text like an item's text, so `includes: ["Buy milk"]` holds
  before anything is added: the driver reads the rows by role with its `texts` helper.
- The message stays until a todo is added; typing does not remove it. So the driver submits the
  blanks only after an added todo has cleared the message of the empty field.
- The app also trims blanks around a todo. That is not driven and no sub-feature: the page and
  the snapshot both show runs of blanks collapsed, so neither a user nor a driver sees it.
- The list items have no controls: there is no way to finish, edit or delete a todo.
- `styles.css` is in `covers` because the message is hidden with the `hidden` attribute, which a
  `display` rule in the stylesheet would override.
