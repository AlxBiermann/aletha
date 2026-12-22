---
covers:
  - server.mjs
  - store.mjs
last_verified: 2026-12-22
status: verified
---

# Keep a todo list

## Sub-features

- A new database lists two todos: `Read the docs`, done, and `Write a test`, open.
- Adding a todo answers `201` with the todo and its `location`, and stores it open, its title trimmed.
- An added todo is the last of the list.
- A blank title is refused with `422`, and nothing is added.
- Ticking a todo off stores its `done` and leaves its title and every other todo as they were.
- Renaming a todo stores its title and leaves its `done` and every other todo as they were.
- A change with one bad value is refused with `422`, and none of its values is stored.
- Removing a todo answers `204` and deletes its row and no other.

## How to get to it (user POV)

A client program sends JSON to the address the API printed: `GET /todos` lists, `POST /todos` with a
`title` adds, `PATCH /todos/<id>` with `title`, `done` or both changes, `DELETE /todos/<id>` removes.
There is no sign-in and no route that reads one todo.

## Driving it with aletha verify

`drivers/keep-todos.mjs` walks one todo through its life: list, add, tick off, rename, remove. It
compares every answer with the values a client reads, and after every write it reads the `todos` table
with `drive db diff`, whose line of counts shows that this row changed and no other. The two refusals
are followed by a diff without a change. At the end the list is the seeded one again.

## Gotchas

- The driver expects id `3` for the added todo: the seed takes 1 and 2, and ids are never used twice.
- SQLite keeps `done` as `0` or `1`; the API answers `false` or `true`.
- `GET /todos/<id>` answers `405`, not the todo: read a todo from the list.
