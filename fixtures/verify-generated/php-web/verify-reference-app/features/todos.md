---
covers:
  - public/app.js
  - templates/index.html.twig
  - src/Controller/PageController.php
last_verified: 2026-12-21
status: verified
---

# Todos

## Sub-features

- The list starts empty, without an error.
- The button "Add" and the Enter key each add the typed todo at the end of the list.
- A todo is listed without the blanks typed around it.
- Adding a todo empties the field.
- An empty field, or one with only blanks, is refused with "Enter a todo first" and adds nothing.
- The error disappears when a valid todo is added.
- The list belongs to the open page: it is empty again after a reload.

## How to get to it (user POV)

Open the app's start page. The section "Todos" has the field "New todo", the button "Add" beside it
and the list below. The error appears between the field and the list.

## Driving it with aletha verify

`aletha verify drive todos` submits the empty field, adds "Buy milk" (typed with blanks around it)
with the button, submits blanks with Enter and adds "Call the bank" with Enter. After each step it
compares the whole list and every alert on the page with what must be there, and after each add that
the field is empty. It ends with a reload, an empty list and a console without errors. Screenshots:
`todo-refused` and `todo-list`.

## Gotchas

- A snapshot trims every text, so it cannot show that the app trims a todo. The driver asks for the
  list item by an XPath on its exact text instead; with the trimming removed that call fails with
  "does not match any elements".
- The page validates in `public/app.js`. `src/Domain/Todo.php` and `src/Domain/EmptyTodo.php` hold the
  same rule, but no controller uses them, only `tests/Domain/TodoTest.php`: a change there does not
  reach the page, which is why `covers` leaves them out.
- The error text is in the template; the script only shows and hides it.
- After the reload the empty list itself shows that the page loaded again.
