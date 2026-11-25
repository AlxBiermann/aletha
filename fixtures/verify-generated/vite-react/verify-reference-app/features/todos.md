---
covers:
  - "src/App.jsx"
last_verified: 2026-11-25
status: verified
---

# Todos

## Sub-features

- A todo typed into the input `New todo` is appended to the list by pressing Enter.
- The button `Add` appends it as well.
- New todos go to the end of the list, and the input is empty again after each one.
- An empty input, or one of blanks only, adds nothing and shows the message `Enter a todo first`.
- The message disappears with the next todo that is added.

## How to get to it (user POV)

Open the app's address. The section `Todos` holds the input labelled `New todo`, the button `Add`
and, below them, the list. Type a todo and press Enter or click `Add`.

## Driving it with aletha verify

`aletha verify drive todos` opens the app and asserts an empty list without a message. It clicks
`Add` with an empty input and asserts the message `Enter a todo first` and no list item. It fills
`Buy milk` and asserts that the text is in the input and the list still empty, presses Enter and
asserts that the message is gone, that the list is exactly `Buy milk` and that the input is empty.
It submits three blanks with Enter and asserts that the message is back and the list unchanged.
It fills `Walk the dog`, clicks `Add` and asserts that the message is gone again and that the list
is exactly `Buy milk`, `Walk the dog`, in this order. It saves the screenshot `todos.png` and
asserts that the page logged no error.

## Gotchas

- A snapshot prints the text of the input like the text of a list item
  (`- textbox "New todo" [active] [ref=e9]: Buy milk`), so `includes: ["Buy milk"]` alone does not
  show that the todo is in the list. The driver reads the `listitem` lines and the `textbox` line
  out of the snapshot (`listItems` and `inputText` in `drivers/todos.mjs`) and compares the whole
  state.
- The snapshot puts some texts in double quotes (`- listitem [ref=e14]: "Buy: milk"`, `"42"`,
  `"yes"`), and `listItems` would return them with the quotes: the driver's todos are plain
  words.
- The message is a paragraph with the role `alert`; the snapshot prints it as
  `- alert [ref=e13]: Enter a todo first`. Assert the text, which stands after the ref.
- The empty list is the line `- list` without children; `listitem` appears only once a todo is
  there.
- An input that holds only blanks is printed without text, like an empty one.
- The todos are kept in the component's state (`useState` in `src/App.jsx`) and nowhere else, so a
  page that is loaded again starts with an empty list. No driver shows that: `aletha drive web`
  cannot load the page again, and after a second `open` the list is empty whatever the app
  stores, because the browser profile is new.
