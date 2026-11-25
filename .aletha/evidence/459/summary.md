## Summary

Ticket #459 (V-2) asked to show click, type, snapshot, screenshot, video, console and trace on a real Electron app. The `verify-aletha` skill has a new feature `drive-electron`: its driver starts the Electron reference fixture with a hidden window and a debugging port the system picks, attaches with `aletha drive web attach`, runs every verb against the app's real page, closes the session and stops the app. No product code changed: the drive found no defect in `attach`. The drive needs the fixture's install and Electron's binary, so it runs locally only; its complete output is under "Risks and deviations".

## Changes

- New driver `.agents/skills/verify-aletha/drivers/drive-electron.mjs`: `node .agents/skills/verify-aletha/scripts/drive.mjs drive-electron`.
- It starts Electron with `--hidden --remote-debugging-port=0` and a temp profile and reads the port from the line `DevTools listening on ws://127.0.0.1:<port>/…` when it arrives on stderr; no fixed port, no sleep, no polling.
- It asserts each verb on the fixture's page: the snapshot shows the heading, `Electron 45.4.1` (the main process's answer over IPC) and `Count: 0`; a click makes it `Count: 1`; `fill` plus Enter and `type` plus Enter add two todos; `console` lists `reference app ready`; the screenshot is a PNG.
- After the screenshot it records a video with a chapter and a trace, and fails when the video is a recording without frames (1530 bytes or less) or the trace zip lists no entry below `screencast/`: the two results a hidden window gave before `attach` kept focus emulation on.
- `close` must leave the app running (the process is alive and `/json/version` answers); a click afterwards must exit 1 with the line naming `open` and `attach`.
- The driver stops the app itself with SIGTERM to the process ID it started, never by a name pattern, checks with `ps` that no process with the temp profile is left, and then expects `attach` to exit 1 with the nothing-answers line. After a failed drive it still closes the session, kills what is left by process ID and removes its files; a CLI call that hangs is killed after 120 s.
- Without the fixture's install, or without Electron's binary, the driver fails before anything else and names the command to run; it never downloads.
- New feature map `.agents/skills/verify-aletha/features/drive-electron.md` (covers `packages/cli/src/verify/attach*` and `fixtures/reference/electron/**`, so a change to either asks for a new drive) and a section "Electron" in `docs/architecture/drive.md`.

## After merge

- Optional, and best before the merge, in the worktree `/Users/alexanderbiermann/Develop/trellis-worktrees/459`, in this order. First the tests, while the fixture is not installed: `pnpm gate --phase exec`. With the fixture installed, one test of `packages/cli/src/init/gate-plan.test.ts` fails with `EEXIST` (#488, not part of this change).
- Then the install and the real drive: `pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts`, `pnpm --dir fixtures/reference/electron exec install-electron`, `node .agents/skills/verify-aletha/scripts/drive.mjs drive-electron`. The drive must exit 0 and end with `drive drive-electron: ok`. The agent leaves the install in place after the last `ship`; before another test run remove it with `rm -rf fixtures/reference/electron/node_modules`.

## Risks and deviations

- The real drive is no stored proof, as the ticket says: `gate-exec` has no fixture install and no network. CI re-runs P1 (the fail-closed line without the install), P2 (driver contract, map, listing) and P3 (the map's `covers`). I ran the drive three times in a row on macOS on 2026-11-25, and twice more after the review fixes: exit 0 each time, the same transcript byte for byte within each round, about 17 s each. The reviewer ran it once more with the same result.
- One assertion goes beyond the ticket's sentence "Nothing but the right container, the named entries is asserted about a file": the video must be larger than 1530 bytes, the size of a recording without frames. The orchestrator asked for it; the size itself is not printed.
- Checked that both assertions catch the defect: the same steps through Playwright's own `attach --cdp` (no focus emulation) on the same hidden app gave a video of 1530 bytes and a trace zip with `trace.trace`, `trace.network` and `trace.stacks` only; through `aletha drive web attach` each of 3 traces listed 2 entries below `screencast/` and the video was 50 KB.
- The transcript shows `<repo>` in the console line: `console` prints the script's `file:` URL with the absolute path of the checkout. The ticket named only `<endpoint>` and `<session>`.
- After SIGTERM the driver waits for the exit event and then for the end of the app's output streams, which Electron's helper processes hold, before it looks at `ps` once. That is an event, not a poll; if a helper ever outlived those streams, the `ps` check would fail the drive and the `finally` would kill the process by its ID.
- P4 is captured as `pnpm gate --phase static`, as the criterion says.
- Review (round 1) asked for six changes in the driver, all made: under `xvfb-run` the clean-up kills Electron first and lets the wrapper end by itself (so the display server is stopped); the two todos are asserted as two list items in order; every clean-up step runs even when one fails; a hanging CLI call is killed after 120 s; a start that fails says `could not start` with the cause; an empty `path.txt` counts as a missing binary. One failure path was run: with `PLAYWRIGHT_BROWSERS_PATH` at an empty folder `video start` fails (no FFmpeg), the drive exits 1 naming that step, and no process, session or output directory is left. A failed start, a hanging call and a failing clean-up step were read, not run.
- Review round 2 approved with two points left as they are: when a CLI call is killed at the 120 s deadline, the Playwright CLI process that call had started is not killed with it (the clean-up's `close` still ends the session's daemon); and the line `killed (SIGKILL) after 120 s` would also name 120 s when someone kills the call from outside earlier.
- The driver has no handler for Ctrl-C: a drive that is killed from outside leaves the hidden app, the session and `.aletha/.cache/drive/drive-electron-<pid>/` behind. `node .agents/skills/verify-aletha/scripts/drive.mjs cleanup` removes the temp profile; the app must be ended by hand. The `drive-web` driver behaves the same way.
- Found on the way and filed as #488: with a reference fixture installed, `packages/cli/src/init/gate-plan.test.ts` (from #479) fails, because it copies the fixture with its git-ignored `node_modules` and then cannot create its own link there. The first `ship` stopped on it in the pre-push gate; I removed the fixture's install, shipped, and installed it again afterwards. Nothing in this PR changes that test.

The drive's complete output, from `node .agents/skills/verify-aletha/scripts/drive.mjs drive-electron` in the worktree (exit 0):

```text
the driver started the Electron reference fixture hidden with --remote-debugging-port=0; it listens at <endpoint>

## attach drives the Electron app the driver started
$ aletha drive web attach <endpoint> --session <session>
attached: <endpoint> (session <session>)
exit 0
ok

## snapshot shows the window, the version from the main process (IPC) and the counter
$ aletha drive web snapshot --session <session>
- main [ref=e2]:
  - heading "Aletha reference app" [level=1] [ref=e3]
  - paragraph [ref=e4]: Electron 45.4.1
  - 'button "Count: 0" [ref=e5]'
  - region "Todos" [ref=e6]:
    - heading "Todos" [level=2] [ref=e7]
    - generic [ref=e8]:
      - text: New todo
      - textbox "New todo" [ref=e9]
      - button "Add" [ref=e10]
    - list
  - generic [ref=e11]:
    - checkbox "Dark mode" [ref=e12]
    - text: Dark mode
exit 0
ok

## click the counter
$ aletha drive web click #counter --session <session>
ok: click #counter
exit 0
ok

## the counter shows one click
$ aletha drive web snapshot --session <session>
- main [ref=e2]:
  - heading "Aletha reference app" [level=1] [ref=e3]
  - paragraph [ref=e4]: Electron 45.4.1
  - 'button "Count: 1" [active] [ref=e13]'
  - region "Todos" [ref=e6]:
    - heading "Todos" [level=2] [ref=e7]
    - generic [ref=e8]:
      - text: New todo
      - textbox "New todo" [ref=e9]
      - button "Add" [ref=e10]
    - list
  - generic [ref=e11]:
    - checkbox "Dark mode" [ref=e12]
    - text: Dark mode
exit 0
ok

## fill the todo input
$ aletha drive web fill #new-todo "Buy milk" --session <session>
ok: fill #new-todo Buy milk
exit 0
ok

## press Enter adds the todo
$ aletha drive web press Enter --session <session>
ok: press Enter
exit 0
ok

## click focuses the todo input
$ aletha drive web click #new-todo --session <session>
ok: click #new-todo
exit 0
ok

## type goes to the focused input
$ aletha drive web type "Walk the dog" --session <session>
ok: type Walk the dog
exit 0
ok

## press Enter adds the second todo
$ aletha drive web press Enter --session <session>
ok: press Enter
exit 0
ok

## the list shows both todos, one list item each
$ aletha drive web snapshot --session <session>
- main [ref=e2]:
  - heading "Aletha reference app" [level=1] [ref=e3]
  - paragraph [ref=e4]: Electron 45.4.1
  - 'button "Count: 1" [ref=e13]'
  - region "Todos" [ref=e6]:
    - heading "Todos" [level=2] [ref=e7]
    - generic [ref=e8]:
      - text: New todo
      - textbox "New todo" [active] [ref=e9]
      - button "Add" [ref=e10]
    - list [ref=e14]:
      - listitem [ref=e15]: Buy milk
      - listitem [ref=e16]: Walk the dog
  - generic [ref=e11]:
    - checkbox "Dark mode" [ref=e12]
    - text: Dark mode
exit 0
ok

## console lists the message the page logged before the attach
$ aletha drive web console --session <session>
Total messages: 1 (Errors: 0, Warnings: 0)

[INFO] reference app ready @ file://<repo>/fixtures/reference/electron/renderer.js:39
exit 0
ok

## screenshot of the hidden window, before video and trace
$ aletha drive web screenshot --session <session>
artifact: screenshot .aletha/.cache/drive/<session>/screenshot-1.png
exit 0
ok

screenshot-1.png starts with 89504e47: PNG

## video start records the hidden window
$ aletha drive web video start --session <session>
recording: video .aletha/.cache/drive/<session>/video-1.webm
exit 0
ok

## video chapter shows a chapter card
$ aletha drive web video chapter Counter --session <session>
ok: video chapter Counter
exit 0
ok

## click while recording
$ aletha drive web click #counter --session <session>
ok: click #counter
exit 0
ok

## video stop writes the video and its chapter file
$ aletha drive web video stop --session <session>
artifact: video .aletha/.cache/drive/<session>/video-1.webm
chapters: .aletha/.cache/drive/<session>/video-1.chapters.json
chapter: Counter
exit 0
ok

video-1.webm starts with 1a45dfa3, has DocType webm and is larger than a recording without frames: WebM

video-1.chapters.json: schema 1, video-1.webm, chapter Counter

## trace start
$ aletha drive web trace start --session <session>
recording: trace .aletha/.cache/drive/<session>/trace-1.zip
exit 0
ok

## click while tracing
$ aletha drive web click #counter --session <session>
ok: click #counter
exit 0
ok

## trace stop writes one zip
$ aletha drive web trace stop --session <session>
artifact: trace .aletha/.cache/drive/<session>/trace-1.zip
exit 0
ok

trace-1.zip starts with 504b0304; its central directory lists trace.trace and at least one entry below screencast/: zip

## the counter shows the three clicks
$ aletha drive web snapshot --session <session>
- main [ref=e2]:
  - heading "Aletha reference app" [level=1] [ref=e3]
  - paragraph [ref=e4]: Electron 45.4.1
  - 'button "Count: 3" [active] [ref=e18]'
  - region "Todos" [ref=e6]:
    - heading "Todos" [level=2] [ref=e7]
    - generic [ref=e8]:
      - text: New todo
      - textbox "New todo" [ref=e9]
      - button "Add" [ref=e10]
    - list [ref=e14]:
      - listitem [ref=e15]: Buy milk
      - listitem [ref=e16]: Walk the dog
  - generic [ref=e11]:
    - checkbox "Dark mode" [ref=e12]
    - text: Dark mode
exit 0
ok

## close ends the session
$ aletha drive web close --session <session>
closed: session <session>
exit 0
ok

the app's process is alive and GET <endpoint>/json/version answers 200

## an action after close exits 1 with one line naming open and attach
$ aletha drive web click #counter --session <session>
drive web: session "<session>" is not open; run `aletha drive web open <url> --session <session>` or `aletha drive web attach <endpoint> --session <session>`
exit 1
ok

the driver sent SIGTERM to the app it started: it ended, none of its processes is left

## attach to the app that is gone exits 1 at once
$ aletha drive web attach <endpoint> --session <session>
drive web: nothing answers at <endpoint>; start the app with --remote-debugging-port=<port> first
exit 1
ok

drive drive-electron: ok
```

## Untested until merge

- Linux: the driver starts the app under `xvfb-run -a` when `DISPLAY` is not set. There the started process is the `xvfb-run` wrapper, so the driver finds Electron's main process as the one process started from the binary with the run's profile and without `--type=` and signals that. None of this has run: no Actions before 2026-12-01, and no job runs this driver afterwards either (the `fixtures` job will drive the fixture through its generated skill, #374 and #375).
- `gate-exec` re-running P1 to P3 on the runner.
