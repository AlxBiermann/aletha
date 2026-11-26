---
covers:
  - "index.html"
  - "renderer.js"
last_verified: 2026-11-25
status: verified
---

# Todos

## Sub-features

- The list under the heading "Todos" starts empty.
- A todo typed into the field "New todo" is added at the end of the list with Enter, and the
  field is emptied.
- The button "Add" adds it the same way.
- An empty field, or one that holds only blanks, adds nothing and shows "Enter a todo first".
- The next todo that is added removes that message.

## How to get to it (user POV)

Start the app (`pnpm run start`). In its window, below the counter, the section "Todos" has the
field "New todo" and the button "Add". Type a todo and press Enter or click "Add": it appears in
the list below.

## Driving it with aletha verify

`aletha verify drive todos` attaches to the running app and asserts an empty list. It fills the
field with `Buy milk` and presses Enter, fills it with `Walk the dog` and clicks "Add", clicks
"Add" on the empty field, fills it with three blanks and clicks "Add", and adds `Read` with
Enter. After each step it reads the `listitem` lines of a snapshot and compares them with the
exact list that must be there, in order (`Buy milk`, `Walk the dog`, `Read` at the end); after
each of the first two it checks that the field's line holds no text; it asserts the message
"Enter a todo first" after both refused attempts and its absence before them and after `Read`.
It ends with `console error` showing `Errors: 0` and the screenshot `todos.png`.

## Gotchas

- A snapshot prints the text in the field like the text of a list item
  (`- textbox "New todo" [ref=e9]: Buy milk`), so a todo's text is in the snapshot before it is
  added. The driver compares the `listitem` lines, never the whole snapshot.
- The app removes blanks around a todo before it lists it (`renderer.js`). No driver can show
  that: a snapshot removes the blanks around every text itself, so a list item reads the same
  whether the app trimmed it or not. It is no sub-feature here for that reason. That a todo of
  blanks only is refused is asserted: without the trimming it would be listed.
- The message is a paragraph with the role `alert` that is hidden until the first refusal: the
  snapshot has no `alert` line before it, and `- alert [ref=…]: Enter a todo first` after it.
- `press Enter` goes to the element that has the focus, which is the field after `fill`.
- The todos live in the page's memory only: every start of the app begins with an empty list.
