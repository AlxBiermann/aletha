# Driving a web surface with `aletha drive web`

For every surface `aletha drive web` drives: a web UI served over http or https, and a desktop app
built on Chromium once a session is attached to it. How to attach is written in that framework's
reference; while this folder holds none for it, the app is a surface without a driver and
`no-driver.md` applies. The driver opens a web page in a headless Chromium of its own, with an
empty profile: no logins, no extensions, nothing of the user's browser.

## What the app must give `launch`

- A URL. `launch` resolves to `{ url, stop }`, and `url` is what the server printed, captured by
  the `ready` pattern of `ctx.start`, not a constant: a port that is taken then fails the launch
  instead of driving someone else's server.
- A server in the foreground whose ready line ends with a newline. If the start script only
  prints its address after the first request, or prints nothing, take the line it does print once
  it is usable.
- One origin, or the list of the others. `open` lets the page load only from the origin of its
  URL. An app whose page calls an API on another port, or loads from a CDN, needs each of them as
  `--allow-origin <origin>` on `open`; a page that stays empty with failed requests in `console`
  is this.

## The session

Every call is a process of its own; what connects them is the session. Use `ctx.session` for all
calls of a run: the runner closes that session when the run ends, so a driver never calls `close`.
Its name is `verify-<app>-<feature>-<8 hex>`, the hex from the skill folder and the root, so it is
the same in every run of a feature from one folder. So two drives of one feature from the same
folder must never run at the same time, even where two instances of the app may: the second
`open` closes the browser of the first. Options follow the action.

```js
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("open the app", ["open", app.url]);
  await web("the list starts empty", ["snapshot"], { includes: ['heading "No tasks yet"'] });
  await web("name a task", ["fill", 'role=textbox[name="New task"]', "Buy milk"]);
  await web("add it", ["press", "Enter"]);
  await web("the task is listed", ["snapshot"], {
    includes: ["Buy milk"],
    excludes: ['heading "No tasks yet"'],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
```

## Actions

| Action                      | What it does                                                                      |
| --------------------------- | --------------------------------------------------------------------------------- |
| `open <url>`                | opens the page; a session of that name that is still open is closed first         |
| `snapshot`                  | prints the page's accessibility tree, one line per element                        |
| `click <target>`            | clicks an element                                                                 |
| `fill <target> <text>`      | replaces the content of an editable element                                       |
| `type <text>`               | types into the focused element, key by key                                        |
| `press <key>`               | presses a key, for example `Enter`, `Escape`, `ArrowDown`                         |
| `console [level]`           | lists the console messages (`error`, `warning`, `info`, `debug`)                  |
| `screenshot`                | saves a PNG and prints `artifact: screenshot <path>`                              |
| `reload`                    | loads the page again in the same browser and prints `ok: reload`                  |
| `style <target> <property>` | prints the computed value of one CSS property of one element                      |
| `perf start`                | starts Chrome's performance trace of the page and prints `recording: perf <path>` |
| `perf stop`                 | writes that trace as one JSON file and prints `artifact: perf <path>`             |
| `metrics`                   | collects garbage, then prints what the page holds, one counter per line           |

`fill` is right for a form field. `type` and `press` are for what listens to keys: a shortcut, a
search box that reacts to each character, submitting with `Enter`.

These actions and the recordings under `Evidence` are all there is.

**`reload`** returns once the browser fired the page's `load` event (it runs Playwright's
`page.reload()`, which waits for `load`). What the page fills in after that, such as an answer of
a server or of Electron's main process, may not be there yet: assert it with the loop of
snapshots under `Assertions that stay stable`, as after any request. What the page kept in
memory starts over; what it stored in the browser is still there (measured: a count in a
component's state went from 1 to 0, a setting in `localStorage` and a value in `sessionStorage`
stayed). No other action does that. `press` sends its key to the page, so a shortcut of the
browser such as `F5` is accepted (`ok: press F5`) and reloads nothing. A second `open` starts a
new browser with an empty profile, without the cookies and the `localStorage` of the first: it
shows what the server kept and nothing else, and that a page starts over after it says nothing
about the app. So a promise about the next load of the page is driven with `reload`, whether it
is "still there" or "starts over": assert the state, reload, take a new snapshot and assert it
again. How a driver shows that the reload happened is in `SKILL.md`, step 3.

**`style`** reads what a snapshot does not hold: a snapshot has roles, names, states and text, no
styles. Its whole output is one line with the value, so `includes` on that call asserts it.
`includes` finds its string anywhere in that line: where the value could be part of a longer one
(`12px` in `112px`), compare the call's `out`, trimmed, with the value and fail with `ctx.fail`.

- The value is the computed one, not the text of the stylesheet. A colour written `#1a1a1a` was
  printed `rgb(26, 26, 26)`, a background nobody set `rgba(0, 0, 0, 0)`, `max-width: 32rem`
  `512px`. Run the call by hand in both states and assert what it printed.
- Ask for one property, not a shorthand: `background-color`, since `background` printed
  `rgb(255, 255, 255) none repeat scroll 0% 0% / auto padding-box border-box`.
- Read it from the element the app's CSS rule sets it on; find that rule in the stylesheet
  first. A page whose rule paints the root element (`:root.dark { background: … }`) answers on
  `html`: `style html background-color` changed with the setting, while
  `style body background-color` printed `rgba(0, 0, 0, 0)` in both states.
- The target is one element, written like every target (`Handles`); one that matches several is
  refused. A property is written in lower case (`background-color`).
- A custom property (`--accent`) is printed as the stylesheet has it (`#ff0000`). A property
  that starts with `-`, a custom one or a prefixed one such as `-webkit-line-clamp`, needs `--`
  before the two arguments and every option before that:
  `["drive", "web", "style", "--session", ctx.session, "--", "html", "--accent"]`. The `web`
  function of the example above puts `--session` last, so such a call goes to `ctx.aletha`
  directly; without the `--` the answer is `error: unknown option '--accent'`.
- Exit 1 with one line: a property the element has no value for, which is also what a misspelt
  property and a custom property nobody set give (`html has no computed value for "--accent"`),
  and a target that is empty or starts with `-`.

**`metrics`** counts what the page holds at that moment. It collects garbage first, so a counter
shows what is still reachable and not what waits to be collected: two calls in a row on a page
nobody touched printed the same numbers, `JSHeapUsedSize` apart, which moved by a few bytes. Its
output is eight lines `<Name> <n>`, always these, in this order (a page of a small React app):

```text
Documents 1
Frames 1
JSEventListeners 161
LayoutObjects 26
Nodes 43
Resources 0
JSHeapUsedSize 2048016
JSHeapTotalSize 2703360
```

- `--max <Name>=<n>` sets the most a counter may be; repeat it for each counter with a budget:
  `["metrics", "--max", "Nodes=60", "--max", "JSEventListeners=180"]`. The eight lines are
  printed either way; then a counter above its budget fails the call, and with it the drive, with
  exit 1 and one line that names each counter over it, its value and its budget:
  `--max Nodes=1 --max Documents=0` ended with
  `drive web: metric over --max: Nodes is 43 (max 1), Documents is 1 (max 0)`. A budget is a
  maximum: a counter that reads lower never fails it.
- Every counter takes a budget except `JSHeapTotalSize`, which is what V8 reserved, not what the
  page holds. `--max JSHeapTotalSize=<n>` is refused before anything is read, with
  `drive web: --max takes no budget for JSHeapTotalSize (what V8 reserved, not what the page holds); budget JSHeapUsedSize`.
  So is a name that is no counter (the line lists the ones that take a budget) and a value that
  is no whole number (`--max takes Name=number, e.g. Nodes=1500`).
- The driver's own actions count. The first action with a target (`click`, `fill`, `style`) after
  the page loaded added 13 to `JSEventListeners` (161 to 174) and 1 to 3 to `Nodes`, 1 even for a
  `style`, which changes nothing on the page. A second such action, `snapshot`, `screenshot`,
  `press` and `console` added nothing, and a `reload` took it all back. So measure a budget by
  hand at the place in the journey where the driver calls `metrics`, after the same actions.
- `JSHeapUsedSize` read between 2048016 and 2075452 on the same page in the same state, and
  2944280 after two clicks, while `Nodes` went from 43 to 44. Budget the counts of things
  (`Nodes`, `JSEventListeners`, `LayoutObjects`, `Documents`, `Frames`) before the heap, and give
  the heap a wide margin when a feature promises something about it.

A budget belongs to a feature that promises that something does not pile up: a list that is
cleared again, a dialog opened and closed, a view left and entered again. Write the number into
the map's `Sub-features` ("the page holds at most 60 nodes after the dialog was opened and closed
three times") and have the driver call `metrics` with that `--max` at that place. Take the number
from a call by hand after the same actions, plus a margin you choose: the counts of things did
not move between runs, so a margin of a few covers them and still fails on what piles up with
each repetition. A budget counts what the page holds, never how long something took: `metrics`
prints no time, and a driver asserts no duration, neither of a call nor one read out of a `perf`
trace. A time differs between runs and machines; the counts above were the same in every run in
the same state.

**`perf start`** and **`perf stop`** record Chrome's performance trace of the page between them,
for a reviewer who wants to see what an interaction cost. Like every action they need the
session's page, so they come after `open` (or `attach`). The file goes to the session's output
directory (`Evidence`); give it a fixed `--name` on `perf start`, which a later run replaces, or it
is `perf-<n>.json`. A second `perf start` before `perf stop` is refused with exit 1 and the line
`drive web: perf "<name>" is already recording in session "<session>"`, which names the
`perf stop` to run first. A `perf stop` with nothing recording is refused with exit 1 and
`drive web: no perf is recording in session "<session>"`, which names the `perf start`. The file is JSON with
`traceEvents` and `metadata`, and large: 130 to 150 KB with no action between start and stop, 520
to 600 KB around one click, 1.2 MB around three. It recorded beside a running `trace` and a
running `video`. A driver asserts only that `perf stop` printed its `artifact: perf` line, and
reads nothing out of the file: the trace is evidence to attach, not a result to check.

In a driver, with the `web` function of the example above:

```js
await web("start the perf trace", ["perf", "start", "--name", "counter"]);
for (let i = 0; i < 3; i += 1) {
  // A name between slashes is a regular expression: the counter's name changes with each click.
  await web("click the counter", ["click", "role=button[name=/^Count: /]"]);
}
await web("stop the perf trace", ["perf", "stop"], { includes: ["artifact: perf"] });
await web("the page holds what the map allows", [
  "metrics",
  "--max",
  "Nodes=50",
  "--max",
  "JSEventListeners=180",
]);
```

What is still out of reach: where an element is on the page, whether one covers another, what a
picture or a canvas shows, how long anything takes, and everything else that is no computed value
of one element and no counter of `metrics`. A screenshot or a trace shows that to a reviewer and
proves nothing to the runner. Step 3 of the generator says what becomes of a feature that
promises it.

## Handles

Take the first snapshot through the runner, with a driver that only opens the page and calls
`snapshot` (`SKILL.md`, step 3). It shows what a user can reach:

```text
- heading "Greeter" [level=1] [ref=e2]
- textbox "Name" [ref=e3]
- button "Greet" [ref=e4]
- status [ref=e5]: Hello, Ada
```

The snapshot is YAML, and it quotes what YAML would read as something else. A line whose name
holds a colon followed by a blank is printed in single quotes as a whole
(`- 'button "Count: 0" [ref=e5]'`). A text is printed in double quotes when it holds a colon
followed by a blank, is a number or a word such as `yes`, `off` or `true`, or starts with a
bracket (`- listitem [ref=e9]: "Note: call back"`, `"42"`, `"[draft]"`). A state stands in
brackets between the name and the ref (`- checkbox "Agree" [checked] [ref=e7]`). `[active]` marks
the element that has the focus and moves with every action.

A target is, in this order of preference:

1. a role with its accessible name, as the snapshot prints them: `role=button[name="Greet"]`;
2. a label, a test id or another attribute the app's own tests use: `[data-testid="greet"]`, `#greet`;
3. a Playwright locator when neither says it: `getByRole("row", { name: "Ada" })`.

A ref (`e4`) is a target too, but never one to write into a driver: refs number the elements of the
page as it is at that moment, so one written into a driver points at another element as soon as
the page holds one element more. A target that matches several elements is refused; make the
name more specific instead of picking by position. A target that matches nothing fails at once
with a line naming `aletha drive web snapshot`.
After a `reload` every ref is a new one (`e12` became `f1e12`), and the old one is refused with
`Ref e12 not found in the current page snapshot`. A role with its name, a selector and a locator
stay what they were.

## Assertions that stay stable

- Assert on a snapshot with `includes`. An element's role and name come first on its line and its
  text last, with the ref and its state in between: assert `button "Greet"` or `Hello, Ada`,
  never a string that holds a ref or spans one. A state is asserted with its role and name in one
  string, `checkbox "Agree" [checked]`, and its absence with the same string in `excludes`; keep
  `[active]` out of every assertion.
- `includes` looks at the whole snapshot, not at one element. The text in a form field is printed
  like the text of any other element (`- textbox "New task" [ref=e3]: Buy milk`), so
  `includes: ["Buy milk"]` holds as soon as the text is typed, before anything is added, and it
  cannot say in which order two rows stand. Where the feature promises that, read `out` of what
  the snapshot call resolves to (`{ code, out }`) with a reader that returns every row of the
  role, compare the whole list with what must be there, and fail with `ctx.fail`:

  ```js
  const LINE = /^( *)- ('?)([a-z-]+)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*\2(?::(?: (.*))?)?$/;

  /** The text of each `role` element in the snapshot `out`, in order; `""` where it has none. */
  export function texts(ctx, out, role) {
    const rows = [];
    for (const line of out.trimEnd().split("\n")) {
      if (/^ *- \/[a-z-]+: /.test(line)) continue; // a property, such as a link's `/url`
      const element = LINE.exec(line);
      if (!element) return ctx.fail(`cannot read the snapshot line: ${line}`);
      const [, { length: depth }, , name, text = ""] = element;
      for (const row of rows) {
        row.open &&= depth > row.depth;
        if (row.open && text) row.texts.push(text);
      }
      if (name === role) rows.push({ depth, open: true, texts: text ? [text] : [] });
    }
    return rows.map((row) => row.texts.join(" "));
  }
  ```

  Copy it as it is and keep it strict: a pattern for the one shape you see today skips the
  others, and a driver that skips a row passes when the app adds one it must not add. Measured,
  one list printed `- listitem [ref=e4]: Plain`, `- listitem [ref=e5]` for a row without text,
  `- listitem [ref=e6] [cursor=pointer]: Clickable` with a state, `- listitem "named" [ref=e9]: Titled`
  with a name, and `- listitem [ref=e7]:` with its text on the lines below it (`- text: Child`,
  `- button "Delete" [ref=e8]`). `texts(ctx, out, "listitem")` read them as `Plain`, `""`,
  `Clickable`, `Titled` and `Child`: the text of the row and of what is inside it, never a name. A
  link's or a button's own text is its name, so read rows of links by the role `link`. A line it
  cannot read fails the drive with that line; extend the reader then, never skip the line. A text
  that the snapshot quotes arrives with its quotes: have the driver type plain words.

- Assert the state before the action as well as after it, and what must be gone with `excludes`.
  A check that would also pass on the untouched page proves nothing.
- A snapshot prints every text trimmed, and each run of blanks in it as one blank: a field filled
  with `  two   words  ` was printed `- textbox "New todo" [active] [ref=e9]: two words` before
  anything was submitted. So no snapshot shows that the app trims what was typed, or that it
  kept the blanks as typed; a sub-feature that promises either is one whose result nothing a
  driver can read shows.
- A snapshot shows the page at the moment it is taken, and there is no action that waits. Where a
  result arrives after a request, take snapshots without `includes` in a loop with a fixed number
  of rounds, read `out` of what the call resolves to, and stop when the result is there; then
  assert it with `includes`. Never wait a fixed time.
- Assert on text the app owns. Dates, generated ids, counts of seeded rows that other features
  change, and anything translated by the browser's locale differ between runs and machines.
- `console error` after the journey catches what the page swallowed: a failed request, an
  exception in a handler. Its first line counts the messages (`Errors: 0`).
- For a side effect the page does not show, use `ctx.run` against the data directory `launch`
  made, or a second `open` on the page that lists the result.

## Evidence

A drive's transcript is on its standard output: each call with its label, command, output and
exit code, the launch's address shown as `<url>`. The blocks that start and stop the app also hold
the package manager's own lines, and they are no failure: with `pnpm preview` the stop block of
a passing run read `[ELIFECYCLE] Command failed.` and `killed by SIGTERM`. Files a driver asks
for go to the session's output directory, `.aletha/.cache/drive/<session>/`, which the run's
cleanup leaves in place. It lies at the top of the git repository that holds the app's root, and
in the root itself when no folder above it holds a `.git`. For an app in a subfolder of a larger
repository that is the repository's top folder, not the app's. The directory `aletha` is called
from changes nothing:
`aletha verify drive --root <app>` run from another folder wrote to the same place. The calls
also leave small files of the browser tool there (`cli.config.json`, `page-<time>.yml`,
`console-<time>.log`); the directory is the same in every run, so the timestamped ones add up
until someone removes it. Nothing keeps that directory out of git for you. Before the first
drive, run
`git check-ignore -q .aletha/.cache/probe` at the top of that repository: exit 0 means it is
ignored. Otherwise add the line `.aletha/.cache/` to the `.gitignore` there and name that change
in the hand-over. Give each file a fixed `--name`, so the next run replaces it:

- `screenshot --name <name>` at the states a reviewer wants to see, after the assertion that
  proves them.
- `video start --name <name>`, then `video chapter "<title>"` before each part of the journey,
  then `video stop`: one WebM with a chapter list beside it. Start it after `open`. In a page
  whose Content-Security-Policy allows no inline styles (`style-src 'self'`; measured with the
  policy in a `meta` tag), every `video chapter` adds one error to the console
  (`Applying inline style violates the following Content Security Policy directive`): after two
  chapters `console error` counted `Errors: 2`. The chapters are still written to the chapter
  list, and `video start`, `video stop`, `screenshot` and `style` added none. A driver that
  records a video of such a page asserts `console error` before the first chapter, not after
  it.
- `trace start --name <name>` and `trace stop` around the journey for a Playwright trace (DOM
  snapshots, network, console) that `playwright show-trace` opens. Use it for the feature that is
  hard to debug, not for all of them.
- `perf start --name <name>` and `perf stop` around the interaction whose cost a reviewer should
  see: `<name>.json` in the same directory, Chrome's performance trace, which the CLI's help says
  the Performance panel of Chrome's DevTools loads. It is evidence beside a feature, never its
  proof: a feature that promises a speed stays a draft (step 3 of the generator), with the trace
  beside it for a reviewer. Record one where a reviewer should look, not in every driver.

A video, trace or perf trace that was started must be stopped by the driver, also on the path
where an assertion fails afterwards: stop them before the last assertions, or the file is
discarded with the session (`close` printed `drive web: discarded the unfinished perf "<name>"`).

To make these files a proof's evidence, capture the drive with
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`, then run
`aletha evidence artifacts P1`. After the session-close block and before its verdict, the runner
prints one `artifact: screenshot|video|trace <path>` line for each file a `screenshot`,
`video stop` or `trace stop` call of the driver wrote and exited 0 for, and `evidence artifacts`
registers those files (a video with its chapter count). An `artifact:` line the driver, a
`ctx.run` command or a page prints stays in its block behind `| ` and is never registered; a
perf trace is not registered either. An auto-numbered name (`screenshot-1`) is refused, so give
every file a fixed `--name`.

## What goes into the generated skill

- `Launch`: the start command and its ready line, the other origins the page loads from, and that
  two drives of one feature never run at the same time.
- `Doctor`: that the first `open` reports a missing Playwright or browser with the command that
  installs it; `doctor` itself does not check for the browser.
- `Drive`: where the handles come from (roles and names, or the test ids of the app's own tests)
  and the account the drivers sign in with.
- `Evidence`: the output directory above, the file that keeps `.aletha/.cache/` out of git as
  `git check-ignore -v .aletha/.cache/probe` names it, and which features take screenshots or a
  video.
- `Cleanup`: that the output directory stays and grows with every run, that neither the runner
  nor `aletha verify cleanup` removes it, and the command that removes it once nobody needs its
  files. And that the browser session is closed however a drive ends: by the runner at the run's
  end and on Ctrl-C or a `kill`, and for a run killed with `kill -9` by `aletha verify cleanup`,
  which closes the session that run recorded (`closed session <session> of <dir>`) and no session
  opened by hand. The skeleton's `Cleanup` words say this already; keep them.
- Each map's `Gotchas`: what the page does that a driver must know (a result that arrives late, a
  dialog that steals focus, a list whose order is not fixed).
