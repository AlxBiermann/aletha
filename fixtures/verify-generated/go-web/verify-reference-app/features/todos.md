---
covers:
  - internal/web/static/index.html
  - internal/web/static/app.js
  - internal/web/web.go
last_verified: 2026-12-21
status: verified
---

# Todos

## Sub-features

- The page opens with an empty list and no message.
- A todo typed into `New todo` is added with the Enter key or with the button `Add`.
- New todos go to the end of the list, and the field is empty again after each one.
- Blanks around a todo are removed.
- Adding an empty field, or one that holds only blanks, adds nothing and shows the alert
  `Enter a todo first`.
- The alert goes away when the next todo is added.
- The list lives in the page's memory only: after a reload it is empty.

## How to get to it (user POV)

Open the app's address. The section `Todos` in the middle of the page holds the field `New todo`, the
button `Add` beside it and the list below.

## Driving it with aletha verify

`aletha verify drive todos` adds one todo with Enter and one with the button, the second with blanks
around it, then adds the empty field, adds a third todo, and adds a field of blanks. After each step it
compares the whole list, in order, and every alert of the page with what must be there, and after each
added todo also that the field is empty. It asserts that the console holds no error, reloads the page
and asserts that the list is empty. It saves the screenshots `todos-listed` and `todos-refused`.

## Gotchas

- A snapshot prints every text trimmed, so it cannot show that blanks were removed. The driver selects
  the item with `xpath=//li[text()="Call Ada"]`, which compares the text as the page holds it: with
  blanks around it nothing matches and the `style` call fails.
- The alert is in the page from the start and only hidden, so it is not in the snapshot until a todo is
  refused. The driver asserts that it is absent before each refusal.
- After a refusal the field keeps the blanks that were typed. `fill` replaces them.
- `NewTodo` in `internal/domain/domain.go` holds the same rule and message, but the page does not call
  it: `app.js` has its own copy. A change to one does not change the other.
