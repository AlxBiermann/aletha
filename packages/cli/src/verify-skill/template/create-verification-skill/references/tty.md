# Driving a command line or a terminal UI with `aletha drive tty`

For a product that is a command: one that prints and exits, one that asks, one that fills the
terminal. `drive tty` runs it in a terminal of its own, types keys and reads the visible screen.

It needs the system's `script` command (part of macOS; on Linux in util-linux) and the package
`@xterm/headless` in the repository or above it. Without one of them `start` fails with a line that
names the install. Where the repository has no `node_modules`, the one of the Aletha CLI is used.

## Features are journeys of a user

Not one feature per subcommand. A feature is what someone sits down to do: "keep a list" adds an
entry, refuses an empty one, lists them and finds them again at the next start. A prompt is part of
the journey that asks, answered both ways. A full-screen view is a journey of its own.

Each journey asserts what the user sees, the exit code, and the state the command left (the file it
wrote), and holds one rejecting case at least, with its exit code, its message and the proof that
nothing was stored.

## What `launch` gives

A command has no address: `launch` resolves to `{ url: null, stop }`, with `stop` a function that
does nothing, and whatever the drivers need. State goes into the run's own folder.

```js
export async function launch(ctx) {
  const data = await ctx.tempDir();
  return {
    url: null,
    stop: () => {},
    data,
    command: ["env", `APP_HOME=${data}`, "node", "app.js"],
  };
}
```

`env NAME=value` in front of the command is how it gets a variable: the terminal has the run's
minimal environment, `TERM=xterm-256color`, `NO_COLOR=1` and nothing of the caller's shell. Run the
command as a user's shell does: the installed command, or in the package's own checkout the file its
`bin` entry names (`./bin/app.js`), not a package script, whose runner prints lines of its own. Look
at what a user's own configuration in the home directory would change; point it at the run's folder
too.

`doctor` checks what the command needs to start: its runtime, its dependencies, its build. An app without
the last two needs no install, and still has files to check.

## A command that prints and exits

Without a prompt it needs no terminal, and there standard output and standard error can be told
apart, which a terminal cannot. Such a command may also be run by hand while you explore, with its state
in a scratch folder. In a driver, run it with `ctx.run`:

```js
/** Runs the command without a terminal; its lines come marked `out: ` and `err: `. */
export function once(ctx, app, label, args, expect = {}) {
  const script = `"$@" >"$0/out" 2>"$0/err"; code=$?
sed 's/^/out: /' "$0/out"; sed 's/^/err: /' "$0/err"; exit $code`;
  const command = ["-c", script, app.data, ...app.command, ...args];
  return ctx.run("sh", command, { label, ...expect });
}
```

`await once(ctx, app, "an empty text is refused", ["add", ""], { exit: 2, includes: ["err: "], excludes: ["out: "] })`
holds only when the message went to standard error and nothing to standard output. In this function
`$0` is the run's data folder: use another folder when the app would trip over the two files.

## A prompt or a full-screen view

```js
export default async function drive(ctx, app) {
  const tty = (label, args, expect = {}) => {
    const [action, ...rest] = args;
    const call = ["drive", "tty", action, "--session", ctx.session, ...rest];
    return ctx.aletha(call, { label, ...expect });
  };
  await tty("ask to remove the first entry", ["start", "--", ...app.command, "rm", "1"]);
  await tty("the question is on the screen", ["wait", '^remove "Buy milk"\\?']);
  await tty("say no", ["send", "n"]);
  await tty("confirm", ["press", "Enter"]);
  await tty("the command ends with 1", ["exit-code", "--expect", "1"]);
  await tty("and says that it kept it", ["screen", "--expect", "^kept$"]);
}
```

The session goes before the other arguments: after `start`, everything behind `--` is the command.

| Action                             | What it does                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| `start [--cols] [--rows] -- <cmd>` | runs the command in a new terminal, 80x24 unless you say otherwise             |
| `wait <regex> [--timeout <s>]`     | returns once the visible screen matches; fails after 30 seconds                |
| `screen [--expect <regex>]`        | prints the visible screen and the cursor, and judges it                        |
| `send <text>`                      | types text; it does not press Enter                                            |
| `press <key>`                      | presses `Enter`, `Escape`, `Space`, `ArrowDown`, `Ctrl-C`, `F1`, one character |
| `resize <cols> <rows>`             | changes the size, as a user dragging the window does                           |
| `exit-code [--expect <n>]`         | waits until the command ended and prints `exit: <n>`                           |

- **Wait on the screen, never on time.** After every key, `wait` for what it changes before the next
  key and before `screen`: the key is delivered at once, the program draws a moment later. Wait for
  something that was not there before the key, or the wait returns on the old screen.
- A pattern is matched against the visible rows with `^` and `$` at the ends of a row, blanks at the
  end of a row removed. Escape what a regular expression reads as its own (`\\[`, `\\?`), and mind the
  second backslash in a JavaScript string.
- `screen` prints each row behind `| `, leaves out empty rows at the end, then prints
  `cursor: row 1, column 7 of 80x24`, with `, full-screen view` while the program shows one, and
  `ended: with exit 0` once the command ended. Its last screen can still be read then. To assert what
  is **not** there, use `excludes` on a `screen` call.
- Only the visible screen can be read. Give a command that prints more than 24 lines more `--rows`,
  or run it with `once`.
- One terminal per session: a second `start` ends the first command. A journey over a restart is a
  second `start` with the same data folder. The session's name is the same in every run of a feature
  from one folder, so two drives of one feature never run at the same time.
- The transcript shows the text of `send` as it is, also at a prompt that hides what is typed: type a
  password made for the test, never a real one.
- Colour, bold and inverse text are not printed. A state only a colour shows is one a driver cannot
  read: that promise stays a draft (step 3 of the generator).
- A program killed by Ctrl-C reports 130 when it handles the key itself or the shell reports the signal.
  That it gave the terminal back shows when the same terminal is used again: start
  `sh -c '<command>; read line; echo "read $line"'`, press `Ctrl-C`, then type a line and wait for it.
- The runner ends the terminal and every process in it when the run ends, so a driver never calls
  `close`. Leave a program with its own key all the same: that key is part of the journey. The transcript
  has no stop block then, but one titled `close the terminal session` and one titled `close the browser
session`, whose failure says nothing here; look for the command itself with `pgrep`.

## What goes into the generated skill

- `Launch`: that there is no server, the command every driver runs, its environment and where its state
  lies.
- `Doctor`: that the first `start` reports a missing `script` or `@xterm/headless` with its install.
- `Drive`: the command line a person types to do the same by hand.
- `Evidence`: a run leaves its transcript, which holds each screen as text, and no file; a proof is that
  transcript, captured with `aletha evidence run` where the repository has `.aletha/policy.json`, without
  `evidence artifacts`.
- `Cleanup`: the runner ends the terminal and removes the run's folder; the empty folder
  `.aletha/.cache/drive/<session>/` stays below the top of the git repository.
  `git check-ignore -q .aletha/.cache/probe` there exits 0 when git ignores it; otherwise add the
  line `.aletha/.cache/` to the `.gitignore`.
- A map's `covers`: the modules that hold the command, what it stores and the view.
