## Summary

The ticket asked for the third and last reference repo of V-1: the generator skill `create-verification-skill` gets its Electron knowledge, an agent follows it on the Electron fixture, and the verify skill it produced is committed. The result is the new template file `references/electron.md` and the folder `fixtures/verify-generated/electron/verify-reference-app/` with four mapped features: `counter`, `todos` and `version` (the IPC call `window.app.version()`) have a recorded passing run, `dark-mode` is a draft on purpose. Nothing changes for a user of the CLI: no code changed, only Markdown, the generated folder and one feature map.

## Changes

- New template file `packages/cli/src/verify-skill/template/create-verification-skill/references/electron.md`, installed with the generator by `aletha verify install` (5 files now). It says how `launch` starts an Electron app through `ctx.start` with `--remote-debugging-port=0` and `--user-data-dir` on a temp folder and reads the port from the line `DevTools listening on ws://127.0.0.1:PORT/…`, that every driver begins with `drive web attach`, that closing a session leaves the app running and the runner's stop ends it, what holds in a window that is not shown, what `doctor` checks, and what is not driven (the main process, native menus and dialogs, a second window).
- That file holds what was measured on the Electron fixture (Electron 45.4.1, pnpm, macOS) before and while the skill was generated; the section about Linux says in its first words that it was not run.
- New folder `fixtures/verify-generated/electron/verify-reference-app/`: `SKILL.md`, `app.mjs`, four maps, four drivers and three run records. `launch` runs `pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=TEMP` (on Linux under `xvfb-run -a`) and resolves to the DevTools address; each driver attaches to it.
- `doctor` refuses a missing install and a missing Electron binary and names `pnpm exec install-electron`; on Linux it also refuses a missing `xvfb-run`.
- `version` proves the stack's own feature: the page shows what the main process answers over IPC, and the driver compares it with the version of the installed `electron` package.
- `dark-mode` stays `status: draft`: its driver checks the box three times and then fails with its reason, because a snapshot holds no colours and a driver can neither load the page again (`drive web reload` is #219, not merged) nor start the app a second time on the run's profile.
- `docs/architecture/reference-fixtures.md` has the new bullet "Generated verify skill: Electron" after "Electron".
- `.agents/skills/verify-aletha/features/verify-install.md` names `references/electron.md` in its list of template files, and the feature `verify-install` was driven again (`drive verify-install: ok`).

## After merge

- Nothing is left to do after the merge. Before it, the local drives can be repeated in the worktree `/Users/alexanderbiermann/Develop/trellis-worktrees/374`, in this order: `pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts`
- `pnpm --dir fixtures/reference/electron exec install-electron` (about 120 MB once, cached under `~/Library/Caches/electron`)
- `node packages/cli/src/bin.ts verify doctor --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron` prints `verify doctor ok: verify-reference-app (4 feature(s))`
- `node packages/cli/src/bin.ts verify drive counter --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron` ends with `verify drive counter: ok`, exit 0
- `node packages/cli/src/bin.ts verify drive todos --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron` ends with `verify drive todos: ok`, exit 0
- `node packages/cli/src/bin.ts verify drive version --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron` ends with `verify drive version: ok`, exit 0
- `node packages/cli/src/bin.ts verify drive dark-mode --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron` ends with `verify drive dark-mode: failed`, exit 1: that is the draft, as intended
- `rm -rf fixtures/reference/electron/node_modules` afterwards: until PR #493 is on this branch, a fixture install in the worktree makes `packages/cli/src/init/gate-plan.test.ts` fail with `EEXIST`

## Risks and deviations

- Where the generated skill is not what the template alone would have produced. The same session wrote `references/electron.md` and then generated the skill. Before generating it had read the ticket, `docs/architecture/drive.md` (the ticket names it as the source of the template) and the bullet "Electron" of `docs/architecture/reference-fixtures.md`, which name `--hidden`, the debugging port and the IPC call. So "found on its own" is weaker than it sounds; `.agents/skills/verify-aletha/` and the two other generated skills were not read (their file names were listed once).
- The app was probed by hand before the template was written (start, attach, an attach to the address with the path `/json`, which was refused, every action, close, a second attach, stop, a start without the binary, two instances, a shown window, video and trace): the template says what these runs showed, and the generated skill repeats some of it (no video because of the page's Content-Security-Policy).
- The template got one more paragraph after the first recorded drives: how a passing transcript ends (the stop block with `exited with signal SIGTERM` and `exit 1`, the closing block with `was not open`). The generator was installed again in the copy and the generated `SKILL.md` got the same fact in `Cleanup`, as step 4.4 of the generator allows; `app.mjs`, the drivers and the maps were not changed after their recording, and the skill was not generated a second time from step 1.
- The review changed the skill after its first recording, and `todos` and `version` were recorded again in the copy (`diff -r` empty again). `todos` no longer claims that blanks around a todo are removed: a snapshot removes the blanks around every text itself, so the old check also passed on an app that does not trim; the behaviour is now in the map's `Gotchas`, and the todo of blanks only is still asserted as refused. `version` now compares the whole paragraph line with `Electron` and the installed version instead of looking for a part of it. `SKILL.md` no longer says the app has no tests: the interview had overlooked the fixture's `smoke.mjs`, the app's one end-to-end check, which the generator names as the best source of flows; it reads the page through element ids in code run inside the page and gives a driver no handles.
- A gap this showed in `references/web.md`, not fixed here: it does not say that a snapshot trims and collapses blanks in every text, so a driver cannot assert what an app does with blanks.
- The files were written with the write tool in the worktree first and copied from there into the scratch copy (`.agents/skills/verify-reference-app/`, over the skeleton of `aletha verify new reference-app`), then linted, checked by `doctor` (also with the binary moved away) and driven with `--record` in the copy. The three run records and the three `status: verified` lines were then written into the worktree by hand; `diff -r` between the copy's folder and the committed folder printed nothing.
- This repository's Prettier and ESLint ran over the folder before recording (the fixture has neither); Prettier reflowed one condition in `app.mjs`.
- The scratch copy got a `.gitignore` with `node_modules/` and `.aletha/.cache/`, as `references/web.md` tells the agent. The reference fixture is unchanged: the root `.gitignore` covers both.
- Beyond the template: the `version` driver reads the expected version from `node_modules/electron/package.json`; the first `doctor` message names both install commands.
- Never executed: the Linux branch of `app.mjs` (`xvfb-run -a`) and the `xvfb-run` check of `doctor`. The template does not mention Chromium's sandbox on Ubuntu 24.04 (the `fixtures` job sets a sysctl for it): not measured, so not written.
- Not measured, and said so in the template: a second window. Not measured and not in the template: Windows, a start script that wraps Electron in another tool. From `docs/architecture/drive.md` and not measured here: that `attach` waits 30 seconds for the window unless it gets `--timeout`.
- Timings in the generated `SKILL.md` ("about half a minute" per drive) were taken at a load average of 25 to 35.
- A probe without `--user-data-dir` wrote a profile into `~/Library/Application Support/aletha-reference-electron` on this machine; it was left there (it may have existed before).
- Gaps in files this ticket may not edit, not fixed here. `references/web.md`: in a page whose Content-Security-Policy allows no inline styles, `video chapter` adds one console error (`Applying inline style violates …`), so `console error` after a chapter is not `Errors: 0`; this holds for a web page as well and is now only in `electron.md`. `references/web.md` also says the session's output directory is in the app's repository: with `--root` it is under the directory `aletha` runs in (driven from this checkout: `.aletha/.cache/drive/` of the checkout). The generated `SKILL.md` repeats the template's wording.
- The skill has the same name as the two web ones, `verify-reference-app`, as the naming rule gives it; driven from one checkout all three write to the same `.aletha/.cache/drive/verify-reference-app-` folders, so one fixture's feature is driven at a time (the docs bullet says so).
- Scope grew by one file before `start`: `.agents/skills/verify-aletha/features/verify-install.md` (`shared:`), because its `covers` hold the template folder.
- Missing in the product, not ticketed: a driver cannot start the app a second time on the run's profile, and cannot read a style; `drive web reload` and `style` are #219.
- The drives of step 4 ran in the worktree on macOS after the two install commands above; the fixture's `node_modules` was removed again afterwards. Their complete output, in the order `counter`, `todos`, `version`, `dark-mode`; `counter` and `dark-mode` are from the first round (load average about 25), `todos` and `version` from the round after the review (load average about 10); `counter` passed in that round as well:

```text
$ node packages/cli/src/bin.ts verify drive counter --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron
## start pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-ANll90
| $ electron . --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-ANll90
| 
| DevTools listening on ws://127.0.0.1:60476/devtools/browser/b3f8e6fc-c0c0-43b1-8ff3-15bcbddd3c28
ready
## attach to the app
$ aletha drive web attach <url> --session verify-reference-app-counter
| attached: <url> (session verify-reference-app-counter)
exit 0
## the counter starts at 0
$ aletha drive web snapshot --session verify-reference-app-counter
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [ref=e10]
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## click the counter
$ aletha drive web click "role=button[name=\"Count: 0\"]" --session verify-reference-app-counter
| ok: click role=button[name="Count: 0"]
exit 0
## it shows 1
$ aletha drive web snapshot --session verify-reference-app-counter
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 1" [active] [ref=e13]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [ref=e10]
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## click it again
$ aletha drive web click "role=button[name=\"Count: 1\"]" --session verify-reference-app-counter
| ok: click role=button[name="Count: 1"]
exit 0
## it shows 2
$ aletha drive web snapshot --session verify-reference-app-counter
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 2" [active] [ref=e14]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [ref=e10]
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-counter
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
| 
exit 0
## keep the end state as a picture
$ aletha drive web screenshot --name counter --session verify-reference-app-counter
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-counter/counter.png
exit 0
## stop pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-ANll90
| /Users/alexanderbiermann/Develop/trellis-worktrees/374/fixtures/reference/electron/node_modules/.pnpm/electron@45.4.1/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron exited with signal SIGTERM
| [ELIFECYCLE] Command failed with exit code 1.
exit 1
## close the browser session
$ aletha drive web close --session verify-reference-app-counter
| closed: session verify-reference-app-counter was not open
exit 0
verify drive counter: ok
[exit code 0]
```

```text
$ node packages/cli/src/bin.ts verify drive todos --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron
## start pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-O8QgRM
| $ electron . --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-O8QgRM
| 
| DevTools listening on ws://127.0.0.1:61467/devtools/browser/d742f0b7-5cf3-4aae-af6a-f70df73040ea
ready
## attach to the app
$ aletha drive web attach <url> --session verify-reference-app-todos
| attached: <url> (session verify-reference-app-todos)
exit 0
## the list starts empty
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [ref=e10]
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## name a todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Buy milk" --session verify-reference-app-todos
| ok: fill role=textbox[name="New todo"] Buy milk
exit 0
## add it with Enter
$ aletha drive web press Enter --session verify-reference-app-todos
| ok: press Enter
exit 0
## the todo is listed
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [active] [ref=e9]
|       - button "Add" [ref=e10]
|     - list [ref=e13]:
|       - listitem [ref=e14]: Buy milk
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## name a second todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Walk the dog" --session verify-reference-app-todos
| ok: fill role=textbox[name="New todo"] Walk the dog
exit 0
## add it with the button
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos
| ok: click role=button[name="Add"]
exit 0
## it is listed last
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [active] [ref=e10]
|     - list [ref=e13]:
|       - listitem [ref=e14]: Buy milk
|       - listitem [ref=e15]: Walk the dog
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## add with an empty field
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos
| ok: click role=button[name="Add"]
exit 0
## nothing was added and the refusal shows
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [active] [ref=e10]
|     - alert [ref=e16]: Enter a todo first
|     - list [ref=e13]:
|       - listitem [ref=e14]: Buy milk
|       - listitem [ref=e15]: Walk the dog
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## name a todo of blanks only
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "   " --session verify-reference-app-todos
| ok: fill role=textbox[name="New todo"]    
exit 0
## add it
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos
| ok: click role=button[name="Add"]
exit 0
## nothing was added and the refusal stays
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [active] [ref=e10]
|     - alert [ref=e16]: Enter a todo first
|     - list [ref=e13]:
|       - listitem [ref=e14]: Buy milk
|       - listitem [ref=e15]: Walk the dog
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## name a third todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" Read --session verify-reference-app-todos
| ok: fill role=textbox[name="New todo"] Read
exit 0
## add it with Enter
$ aletha drive web press Enter --session verify-reference-app-todos
| ok: press Enter
exit 0
## it is listed and the refusal is gone
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [active] [ref=e9]
|       - button "Add" [ref=e10]
|     - list [ref=e13]:
|       - listitem [ref=e14]: Buy milk
|       - listitem [ref=e15]: Walk the dog
|       - listitem [ref=e17]: Read
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-todos
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
| 
exit 0
## keep the end state as a picture
$ aletha drive web screenshot --name todos --session verify-reference-app-todos
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-todos/todos.png
exit 0
## stop pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-O8QgRM
| /Users/alexanderbiermann/Develop/trellis-worktrees/374/fixtures/reference/electron/node_modules/.pnpm/electron@45.4.1/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron exited with signal SIGTERM
| [ELIFECYCLE] Command failed with exit code 1.
exit 1
## close the browser session
$ aletha drive web close --session verify-reference-app-todos
| closed: session verify-reference-app-todos was not open
exit 0
verify drive todos: ok
[exit code 0]
```

```text
$ node packages/cli/src/bin.ts verify drive version --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron
## start pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-fMyn77
| $ electron . --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-fMyn77
| 
| DevTools listening on ws://127.0.0.1:61482/devtools/browser/b6eba26c-a7ad-43df-81a9-70d53fb7b06f
ready
## attach to the app
$ aletha drive web attach <url> --session verify-reference-app-version
| attached: <url> (session verify-reference-app-version)
exit 0
## read the page
$ aletha drive web snapshot --session verify-reference-app-version
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [ref=e10]
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## the page went on after the answer
$ aletha drive web console info --session verify-reference-app-version
| Total messages: 1 (Errors: 0, Warnings: 0)
| 
| [INFO] reference app ready @ file:///Users/alexanderbiermann/Develop/trellis-worktrees/374/fixtures/reference/electron/renderer.js:39
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-version
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
| 
exit 0
## keep the page as a picture
$ aletha drive web screenshot --name version --session verify-reference-app-version
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-version/version.png
exit 0
## stop pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-fMyn77
| /Users/alexanderbiermann/Develop/trellis-worktrees/374/fixtures/reference/electron/node_modules/.pnpm/electron@45.4.1/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron exited with signal SIGTERM
| [ELIFECYCLE] Command failed with exit code 1.
exit 1
## close the browser session
$ aletha drive web close --session verify-reference-app-version
| closed: session verify-reference-app-version was not open
exit 0
verify drive version: ok
[exit code 0]
```

```text
$ node packages/cli/src/bin.ts verify drive dark-mode --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron
## start pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-z0JNxa
| $ electron . --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-z0JNxa
| 
| DevTools listening on ws://127.0.0.1:60500/devtools/browser/8ecdad74-9660-427c-9ccd-aab85edacfa1
ready
## attach to the app
$ aletha drive web attach <url> --session verify-reference-app-dark-mode
| attached: <url> (session verify-reference-app-dark-mode)
exit 0
## dark mode starts switched off
$ aletha drive web snapshot --session verify-reference-app-dark-mode
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [ref=e10]
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## switch dark mode on
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is checked
$ aletha drive web snapshot --session verify-reference-app-dark-mode
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [ref=e10]
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [checked] [active] [ref=e12]
|     - text: Dark mode
exit 0
## switch it off again
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is unchecked
$ aletha drive web snapshot --session verify-reference-app-dark-mode
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [ref=e10]
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [active] [ref=e12]
|     - text: Dark mode
exit 0
## switch it on for the next start
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is checked
$ aletha drive web snapshot --session verify-reference-app-dark-mode
| - main [ref=e2]:
|   - heading "Aletha reference app" [level=1] [ref=e3]
|   - paragraph [ref=e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [ref=e10]
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [checked] [active] [ref=e12]
|     - text: Dark mode
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-dark-mode
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
| 
exit 0
## keep the dark page as a picture
$ aletha drive web screenshot --name dark-mode --session verify-reference-app-dark-mode
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-dark-mode/dark-mode.png
exit 0
## stop pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-z0JNxa
| /Users/alexanderbiermann/Develop/trellis-worktrees/374/fixtures/reference/electron/node_modules/.pnpm/electron@45.4.1/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron exited with signal SIGTERM
| [ELIFECYCLE] Command failed with exit code 1.
exit 1
## close the browser session
$ aletha drive web close --session verify-reference-app-dark-mode
| closed: session verify-reference-app-dark-mode was not open
exit 0
✖ dark-mode: dark mode is driven only as far as the box: no action reads a colour, so the dark page is not asserted, and a driver cannot quit the app and start it again on the same profile, so the kept setting is not asserted
verify drive dark-mode: failed
[exit code 1]
```

## Untested until merge

- Linux: no drive of this skill ran there. The start under `xvfb-run -a`, the `xvfb-run` check of `doctor` and Chromium's sandbox on the runner show only when the `fixtures` job drives this skill (#375) on a real Actions run (none before 2026-12-01).
- The drives need the fixture's install and Electron's binary and ran only on this machine; the committed run records are the evidence. The gate only lints the generated folder: P1 to P8 run without the fixture's install.
- `references/electron.md` on any Electron app but the fixture: a bundled app, a start script that wraps Electron, an app with several windows.
