## Summary

Ticket #460 asked for the performance part of V-2: a trace a person can open and a number a command can judge, on every `aletha drive web` session. `aletha drive web perf start` and `perf stop` now write Chrome's own performance trace as one JSON file into the session's output directory, and `aletha drive web metrics` prints eight counters of what the page holds; with `--max Nodes=1500` it exits 1 when a counter is above that budget. Both work on a session started by `open` and on one attached to an Electron app. One thing differs from the groomed design: `metrics` forces a garbage collection before it reads, because without it the counters showed when the collector last ran (a fresh page read 55 nodes, with the collection 41 in every read). There is no timing anywhere: nothing prints or judges a duration.

## Changes

- `aletha drive web perf start [--name <n>]` starts the trace and prints `recording: perf <path>`; `perf stop` writes `<out>/<n>.json` (default `perf-1.json`) and prints `artifact: perf <path>`. Chrome DevTools loads the file in its Performance panel.
- Aletha keeps the running trace in the session's state file and refuses a second `perf start` and a `perf stop` without a start itself, before Playwright is called. Measured again today: Playwright refuses a second start too, but writes the running trace under the second file name afterwards. `open`, `attach` and `close` discard an unfinished trace and say so.
- `aletha drive web metrics` prints `Documents`, `Frames`, `JSEventListeners`, `LayoutObjects`, `Nodes`, `Resources`, `JSHeapUsedSize` and `JSHeapTotalSize`, one per line, after the forced collection.
- `metrics --max <Name>=<n>` (repeatable) still prints the counters and then exits 1 with one line such as `drive web: metric over --max: Nodes is 44 (max 1)`. A counter equal to its budget passes.
- Seven counters take a budget: the six that count objects (the same number in every read of the same page, also with 40 busy processes next to the browser) and `JSHeapUsedSize` (the same to the byte in five of six reads, 0.45 % higher in the sixth, the same series under load). `JSHeapTotalSize` is printed but refused as a budget: it is what V8 reserved and read three different values for the same page.
- Refused with one line before anything is read: `--max Nodes` (no number), a number that is not whole or has more than 15 digits, a name that is no counter (the line lists the seven), `--max JSHeapTotalSize=1`, and `perf start --name media-state` (that file is the session's state).
- Nothing the caller types reaches Playwright except the trace's file name, which must be a drive name and is joined to the output directory by Aletha. No counter name and no `--max` value is sent; a value such as `--filename=x=1` is refused as a malformed budget.
- The `drive-web` driver proves it in a real headless Chromium (trace with the click's `EventDispatch` in it, `--max Nodes=1` failing with the count its own `Nodes` line printed, the same six object counters before and after a reload, the refusals), and once more on a session started by `attach`. The `drive-electron` driver does the trace and two budgets on the Electron fixture. Feature maps and `docs/architecture/drive.md` ("Performance") describe it.

## After merge

- Optional, on a machine with the Electron fixture installed (no stored proof: `gate-exec` has no fixture install): `pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts`, then `pnpm --dir fixtures/reference/electron exec install-electron`, then `node .agents/skills/verify-aletha/scripts/drive.mjs drive-electron`. It must exit 0 and end with `drive drive-electron: ok`. Its output from this worktree is at the end of this page.

## Risks and deviations

- `metrics` sends `HeapProfiler.collectGarbage` before `Performance.getMetrics`. The groomed ticket did not have it; I added it to the ticket text before `start`. Measured on the driver's fixture page: without it a fresh `open` read `Documents=4 Nodes=55` and after two reloads `Documents=5 Nodes=135`; with it `Documents=1 Nodes=41` in 18 reads of three fresh sessions, after reloads, and in 6 reads with 40 busy processes (1-minute load rising from 10 to 31).
- Which counters take a budget was mine to decide. I admit `JSHeapUsedSize` although it is not exact (1491384 in five reads, 1498100 in the sixth, in each of three sessions and under load): the step came at the same read every time, so it follows the calls made and not the time. A budget on it needs room above the measured value; the docs say so. I refuse `JSHeapTotalSize` (2179072, 2441216 and 2703360 for the same page).
- Playwright's own scripts count: after one `click` the page read 29 listeners instead of 16 until the next reload, and one node more while a Playwright trace ran. A budget is a ceiling with room, not an exact value.
- `perf start --name media-state` is refused. The ticket did not have it either (added before `start`): the trace would have been written over the session's state file.
- Code layout differs from the ticket's sketch in one point. `perf.ts` holds the three handlers, but the shared start and stop steps are two functions in `media.ts` (`startNamed`, `stopNamed`) that `trace start|stop` now use too; the existing trace tests pass unchanged. `validate` in `web.ts` became a table of per-action checks, because it was at the complexity limit.
- `docs/architecture/drive.md` changed in two places outside the new section: the list of actions near the top, and the sentence under "Why not Chrome DevTools MCP" that said the performance half is not built.
- In the `drive-electron` driver the trace and the two budgets come before video and trace on purpose: `metrics` opens and closes a CDP session of its own, and the video and trace recorded afterwards still hold frames, so that did not end the focus emulation of `attach`. The last snapshot therefore shows `Count: 4` instead of `Count: 3`.
- With two different `--out` directories on one session Aletha has no state to refuse the second `perf start` from: Playwright refuses it, the line names `close`, and the running trace is lost. `perf stop` checks that the file exists, not its content; the drivers check the content.
- The same name twice (`--max Nodes=100 --max Nodes=5`) judges both budgets.
- Trace size: the driver's trace (one click) was 507 to 533 KB on the opened session, 852 KB on the attached Chromium and 659 KB on Electron; one minute with ten clicks was 6.6 MB. No trace is committed: the output directory is git-ignored, both drivers remove their session's directory, and `aletha evidence artifacts` registers only screenshot, video and trace lines, not `artifact: perf`. For the same reason step 5 of the feature playbook (registering a proof's media) does not apply here.
- The generator's reference for generated skills (`packages/cli/src/verify-skill/template/create-verification-skill/references/web.md`) does not name `perf` or `metrics`; it is outside this ticket's Scope. A generated skill does not use them until that file says they exist. The reviewer asked for a follow-up ticket; I filed none (owner's rule on follow-ups) and reported it to the orchestrator, because #495 is changing that file now.
- By hand on the hidden Electron fixture (macOS, `electron@45.4.1`): `metrics` read `Documents=1 Frames=1 JSEventListeners=16 LayoutObjects=31 Nodes=58 Resources=2` twice in a row and again after one and after three reloads; a second `perf start` was refused; after `perf start` and `close`, a new `attach` and `perf start` recorded again.
- The fixture's install stays in the worktree (`fixtures/reference/electron/node_modules`, git-ignored). Remove it with `rm -rf fixtures/reference/electron/node_modules` if it is in the way.
- P5 is captured as `pnpm gate --phase static`, as the criterion says.
- Review: approved in both rounds, no blocker and no major point. After round 1 the `drive-web` driver no longer looks for a perf file after `close` (Playwright writes one on `perf stop` only, so the check could not fail; the unit test covers the removal), and two comments name `attach`. Left as it is: `metrics` reads the first line of Playwright's output, standard output and error output joined, as `style` does; an answer without the eight counters is refused either way.

The output of `node .agents/skills/verify-aletha/scripts/drive.mjs drive-electron` in the worktree (exit 0):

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

## perf start
$ aletha drive web perf start --session <session>
recording: perf .aletha/.cache/drive/<session>/perf-1.json
exit 0
ok

## click while Chrome traces
$ aletha drive web click #counter --session <session>
ok: click #counter
exit 0
ok

## perf stop writes one JSON file
$ aletha drive web perf stop --session <session>
artifact: perf .aletha/.cache/drive/<session>/perf-1.json
exit 0
ok

perf-1.json parses as JSON; its traceEvents hold an EventDispatch event of type click

## metrics with a budget above the app's node count exits 0
$ aletha drive web metrics --max Nodes=100000 --session <session>
Documents <n>
Frames <n>
JSEventListeners <n>
LayoutObjects <n>
Nodes <n>
Resources <n>
JSHeapUsedSize <n>
JSHeapTotalSize <n>
exit 0
ok

## metrics with a budget below it exits 1 naming the counter
$ aletha drive web metrics --max Nodes=1 --session <session>
Documents <n>
Frames <n>
JSEventListeners <n>
LayoutObjects <n>
Nodes <n>
Resources <n>
JSHeapUsedSize <n>
JSHeapTotalSize <n>
drive web: metric over --max: Nodes is <n> (max 1)
exit 1
ok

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

## the counter shows the four clicks
$ aletha drive web snapshot --session <session>
- main [ref=e2]:
  - heading "Aletha reference app" [level=1] [ref=e3]
  - paragraph [ref=e4]: Electron 45.4.1
  - 'button "Count: 4" [active] [ref=e19]'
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

- `perf` and `metrics` on Linux: `gate-exec` would run the `drive-web` driver (P1) there, and no Actions job runs before 2026-12-01. The counters come from Chromium's own collector and tracer, so I expect the same; it is not measured.
- The `drive-electron` driver on Linux (under `xvfb-run`): it has never run there.
