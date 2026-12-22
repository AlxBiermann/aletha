---
covers:
  - todo.mjs
  - store.mjs
last_verified: 2026-12-22
status: verified
---

# Keep a list

## Sub-features

- `todo list` on a fresh list says `no todos yet`.
- `todo add <text>` stores a todo without the blanks around it and answers with its number.
- `todo list` at a later start shows every todo with its number, in the order they were added.
- An empty text, or one of blanks only, is refused with exit 2 and a message on standard error; nothing is stored.
- Without `TODO_FILE`, `todo add` is refused with exit 2 and a message that names the variable.
- A `TODO_FILE` in a folder that does not exist is refused with exit 2; the folder is not created.

## How to get to it (user POV)

In a shell with `TODO_FILE` set to the file that shall hold the todos: `todo add "Buy milk"`, then
`todo list`, which prints `1. [ ] Buy milk`.

## Driving it with aletha verify

`aletha verify drive keep-a-list` runs `todo add` and `todo list` without a terminal, so standard
output and standard error are told apart. It asserts the exit code and the message of each call, that
a refused call prints nothing on standard output, and the exact content of the todo file after the
two adds and after the refusals.

## Gotchas

- Only the first argument is the text: `todo add two words` adds `two`. Quote the text.
- A todo file that is not JSON ends every command with a stack trace and exit 1. The driver does not
  cover it.
- `todo --help` (exit 0) and an unknown command (the usage on standard error, exit 2) belong to no
  feature and are not driven.
