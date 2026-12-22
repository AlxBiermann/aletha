---
name: verify-reference-cli
description: Drives the Aletha reference CLI (the `todo` command, a todo list for the terminal) as a user does, in a terminal and through pipes, and records that its features pass. Use when verifying a change to todo.mjs, store.mjs or ui.mjs, when a feature of the todo command must be shown to work, or when adding a feature to its map.
---

# Verify reference-cli

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

There is no server, no install and no build: the app is the command `todo`, three `.mjs` files that use
Node's built-in modules only. `launch` starts nothing and prints no ready line; it makes an empty temp
folder and gives the drivers the command to run. That command is the file the `bin` entry of
`package.json` names, run from the root of the repository:

`env TODO_FILE=<temp folder>/todos.json ./todo.mjs <args>`

`TODO_FILE` is the only variable the app reads. It names the JSON file that holds the todos; the first
`todo add` creates it. No sign-in, no secret, no seed: every drive starts with an empty list and adds
its todos with `todo add`. There is no first start to wait for; a whole drive took up to 6 seconds
(`keep-a-list`), 20 (`remove-a-todo`) and 55 (`tick-off-full-screen`), far below the runner's limit of 300.

Two instances may run at once with different todo files, and drives of different features may run
side by side. Two drives of the same feature may not: they share one terminal session.

## Doctor

`aletha verify doctor` lints this skill, then checks and changes nothing:

- `package.json`, `todo.mjs`, `store.mjs` and `ui.mjs` exist. Fix: `git checkout -- <file>`.
- `todo.mjs` is executable. Fix: `chmod +x todo.mjs`.
- `node` on the PATH is as new as `engines.node` of `package.json` asks (24 or newer). Fix: put such a
  Node first on the PATH.

It does not check the terminal itself: when the system's `script` command or the package
`@xterm/headless` is missing, the first `aletha drive tty start` of a drive fails with a line that
names the install. This repository has no `node_modules`; the package comes with the `aletha` CLI.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers reach the app in two ways. A command that prints and exits runs without a terminal, so
standard output and standard error are told apart. The question of `todo rm` and the view of `todo ui`
run under `aletha drive tty`, which types keys and reads the visible rows. The handles are the texts the
app prints: the question, `kept`, `> [ ] <title>` for the selected row and `[x]` for a done one, all
from `todo.mjs` and `ui.mjs`. Every driver also compares the todo file with what it must hold.

To do the same by hand, at the root of the repository:

```sh
export TODO_FILE="$(mktemp -d)/todos.json"
./todo.mjs add "Buy milk"
./todo.mjs rm 1
./todo.mjs ui
```

## Evidence

A drive leaves its transcript on standard output and no other file: each command, its output, every
screen that was read as text, and the content of the todo file. A pass with `--record` also writes
`features/<feature>.run.json` in this skill. The transcript is the proof, with the run record; keep it
with `aletha verify drive <feature> | tee <file>` when someone must read it later. This repository has
no `.aletha/policy.json`, so the `aletha evidence` commands do not run here.

What a proof must show:

- the real user path: the `todo` command and the keys a user presses, never a call into `store.mjs`
  or `ui.mjs`, and never a todo file written by the driver;
- the action and the state it led to, not only the last screen;
- the side effect beside what is visible: the todo file after the action, and after a refused one;
- a mock only where the app has a boundary to an outside system. It has none, so nothing is mocked.

## Cleanup

The runner ends the terminal with every process in it and removes the temp folder, todo file included,
when a drive ends, however it ends. After a run that was killed, `aletha verify cleanup` stops the
process groups, closes the sessions and removes the temp folders that run left, and nothing else.

A drive that opened a terminal leaves the empty folder `.aletha/.cache/drive/<session>/` at the top of
the repository; `.gitignore` lists `.aletha/.cache/`. `rm -r .aletha/.cache` removes it. Neither the runner nor
`aletha verify cleanup` removes evidence: the run records stay in `features/`, and a transcript you
saved with `tee` stays until you delete that file.

## Helpers

The map format and how to add a feature are in `features/README.md`.

`launch` resolves to `app`: `url` (null), `stop` (does nothing), `data` (the run's temp folder), `file`
(the todo file in it) and `command` (the array that runs `todo`, to which a driver adds the arguments).

Exported by `app.mjs` for the drivers:

- `once(ctx, app, label, args, expect = {})` runs `todo` with the array `args` and no terminal. Its
  lines come marked `out: ` and `err: `. `expect` is `{ exit, includes, excludes }`. It resolves to
  `{ code, out }`. It keeps two files, `out` and `err`, in `app.data`. For another environment pass
  `{ ...app, command: [...] }`.
- `tty(ctx, label, [action, ...rest], expect = {})` runs `aletha drive tty <action>` in the session of
  the run, for example `tty(ctx, "leave", ["press", "q"])`.
- `stored(ctx, app, label, todos)` fails unless the todo file holds exactly `todos`, an array of
  `[title, done]`, in this order. The file must exist.

Local to a driver: `refused(message)` in `keep-a-list.mjs`, `answer(text)` in `remove-a-todo.mjs`,
`open(label)` and `terminalIsBack(code)` in `tick-off-full-screen.mjs`.
