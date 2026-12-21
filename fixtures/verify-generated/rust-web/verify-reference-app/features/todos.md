---
covers:
  - crates/reference-web/static/index.html
  - crates/reference-web/static/app.js
  - crates/reference-web/src/main.rs
last_verified: 2026-12-21
status: verified
---

# Todos

## Sub-features

- The list starts empty.
- A todo typed into `New todo` is added with Enter or with the button `Add`, at the end of the list.
- The field is empty again after a todo was added.
- An empty field, or one that holds only blanks, adds nothing and shows the alert
  `Enter a todo first`.
- The alert goes away with the next todo that is added.
- Loading the page again starts with an empty list: todos are not stored.

## How to get to it (user POV)

Open the app. The section `Todos` lies under the counter: a field `New todo`, a button `Add` and
the list below them.

## Driving it with aletha verify

`aletha verify drive todos` submits the empty field, adds `Buy milk` with Enter, submits a field of
three blanks, adds `Walk the dog` with the button and reloads the page. After each submit it compares
the whole list, in order, with what must be there, and asserts that the alert is shown or gone;
after each added todo, that the field is empty. It ends with a console without errors and saves the
screenshot `todos-two.png`.

## Gotchas

- The app trims the blanks around a todo, but a snapshot prints every text trimmed, so no drive can
  show it. It is no sub-feature here.
- The alert stays on screen until a todo is added: reach a state without it before you assert that
  a refused todo shows it.
- The page's own script decides what an empty todo is. `new_todo` in
  `crates/reference-domain/src/lib.rs` holds the same rule and the same message, but the web app does
  not call it: a change there does not change the page.
