---
covers:
  - src/main/java/com/example/reference/MainActivity.java
  - src/main/res/layout/main.xml
  - src/main/res/values/strings.xml
last_verified: 2026-12-22
status: verified
---

# Todos

## Sub-features

- The list is empty when the app starts, and no refusal shows.
- A todo typed into "New todo" is added with the button "Add" or with Enter, and the field is empty
  afterwards.
- A new todo stands below the earlier ones, with quotes and other signs as they were typed.
- An empty todo, or one of blanks only, is refused: "Enter a todo first" shows and the list stays as it
  was.
- The refusal goes away with the next todo that is added.
- Blanks around a todo are removed.
- The todos are kept in memory only: the list is empty again when the app is started again.

## How to get to it (user POV)

Open "Aletha reference app" from the launcher. The field "New todo" stands below the counter, the
button "Add" and the list underneath. The refusal shows between the button and the list.

## Driving it with aletha verify

The driver adds with an empty field, adds "Buy milk" with the button, submits blanks with Enter, then a
todo with quotes and a `$` behind those blanks. After each step it compares the whole screen: the text
in the field, the refusal and the list in its order. It starts the app again and asserts an empty list.
It ends with the app's log. Screenshots: `todos-refused` and `todos-listed`; video: `todos`.

## Gotchas

- Android shows the hint of an empty field as its text; `snapshot` tells the two apart, so a field
  without a value is empty.
- The keyboard covers the lower half of the screen once the field has the focus. The list stays above it
  with two todos; a longer one would not, and what is covered is still in the tree but cannot be tapped.
- The field keeps the blanks after they are refused; the next text goes behind them.
