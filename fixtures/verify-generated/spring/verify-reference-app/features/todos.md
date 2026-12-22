---
covers:
  - src/main/resources/static/app.js
  - src/main/resources/static/index.html
  - src/main/resources/static/styles.css
last_verified: 2026-12-22
status: verified
---

# Todos

## Sub-features

- The list is empty when the page opens, and no alert shows.
- A todo typed into "New todo" is added with the button "Add" or with Enter, and the field is
  empty afterwards.
- A new todo stands at the end of the list, below the earlier ones.
- An empty todo, or one of blanks only, is refused: the alert "Enter a todo first" shows and the
  list stays as it was.
- The alert goes away when the next todo is added.
- Blanks around a todo are removed.
- The todos live in the page only: after a reload the list is empty again.

## How to get to it (user POV)

Open the app at `/`. The section "Todos" stands below the counter: a field labelled "New todo", the
button "Add" beside it and the list underneath. The alert shows between the field and the list.

## Driving it with aletha verify

The driver adds with an empty field and asserts the alert, adds "Buy milk" with the button, submits
blanks with Enter and asserts the alert again, then adds "  Call Ada  " with Enter. After each step
it compares the whole list in order, the alerts and, except after the refused blanks, the text of the
field. It checks the raw text of the second row, reloads, asserts an empty list and ends with an
empty error console. Screenshots: `todos-refused` and `todos-listed`.

## Gotchas

- The snapshot trims every text, so it cannot show whether the app removed the blanks. The driver
  asks `style` for a value of `li:text-matches('^Call Ada$')`, which matches the raw text.
- The alert is in the page from the start and only hidden; a snapshot leaves it out while it is.
  A second refusal proves something only after an added todo has hidden it, hence the order of steps.
- The rule the user meets is in `app.js`. `domain/Todo.java` holds the same rule, but no route uses
  it: a change there does not change this feature, and `TodoTest` covers it.
- The field keeps the blanks after they are refused; the driver does not check that.
