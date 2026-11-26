## Summary

The Electron reference fixture's generated verify skill was generated again as a whole, from step 1 of the installed `create-verification-skill` generator (after #504), by a fresh agent that knew nothing but a scratch copy of the app and the installed generator (a cold read). One cold run was enough: I checked its output without editing it and found no assertion that proves nothing, so the generator's text is unchanged. The committed skill `verify-reference-app` now has four features, `app-version`, `counter`, `dark-mode` and `todos`, all verified with a recorded run; `dark-mode` is no longer a draft, because the driver reloads the attached app and reads the page's colours with `style`. Only the generated folder and one architecture bullet change; the PR has agent paths only.

## Changes

- `fixtures/verify-generated/electron/verify-reference-app/` is replaced by the cold run's output, byte for byte (`diff -r` against the scratch result is empty): `SKILL.md`, `app.mjs`, four drivers, four maps and four run records (`features/README.md` came out identical); all four features are `verified`.
- The feature `version` is now called `app-version` (the agent's choice): `drivers/version.mjs`, `features/version.md` and `features/version.run.json` are removed.
- `dark-mode` is verified: unchecked and light on a fresh profile, checked and dark after a click, both kept after a `reload`, light again after unchecking and kept after the next `reload`, the colours of `html` compared exactly with `style`.
- `counter` now also proves that the count starts over after a `reload`; `app-version` that the page asks the main process again after a `reload`.
- `docs/architecture/reference-fixtures.md`, bullet "Generated verify skill: Electron": generated again by #508 after #504, the four features all verified, the text on `dark-mode` as a draft is gone, `reload` and `style` on an attached app named among what the generator needed.

## After merge

- To drive the committed skill yourself against the real fixture, in the repository root: `pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts`, then `pnpm --dir fixtures/reference/electron exec install-electron`, then `node packages/cli/src/bin.ts verify doctor --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron` (prints `verify doctor ok: verify-reference-app (4 feature(s))`), then `node packages/cli/src/bin.ts verify drive app-version --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron`, and the same with `counter`, `dark-mode` and `todos`; they end with `verify drive app-version: ok`, `verify drive counter: ok`, `verify drive dark-mode: ok` and `verify drive todos: ok`. In the worktree of this ticket the fixture's install and Electron's binary are already in place, so the first two commands only confirm them.

## Risks and deviations

- One cold run, by one fresh agent, in a scratch copy at `/tmp/aletha-508-scratch/electron`: the tracked files of `fixtures/reference/electron/` copied there, `git init`, one commit, `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm exec install-electron`, then `node packages/cli/src/bin.ts verify install --root /tmp/aletha-508-scratch/electron` from this worktree (`installed: .agents/skills/create-verification-skill (5 files)`). The fixture has no build. The agent passed every feature on its first `--record` drive; lint, doctor and its deliberate break of doctor (it moved `node_modules/electron/path.txt` away; doctor named `pnpm exec install-electron`) passed as the generator asks. It also added `.aletha/.cache/` to the copy's `.gitignore`, as `references/web.md` says; that file is not part of the committed output.
- I checked the output without editing it, every `Sub-features` bullet against its driver. `counter`: `Count: 0` on a fresh page; `Count: 1` without `Count: 0`, `Count: 2` without `Count: 1`; after `reload` `Count: 0` without `Count: 2`. `todos`: on a fresh page no alert and an empty list (read from the `listitem` lines); after `Add` on the empty field the alert and still an empty list, so the alert was not on screen before the action; `Enter` adds `Buy milk` as the only item, the alert is gone and the field is empty (read from the textbox line); `Add` appends `Call the plumber` after it, field empty. `dark-mode`: unchecked and `html` light (`background-color` and `color` compared exactly) on a fresh profile; checked and dark after the click; checked and dark after a reload; unchecked and light after the second click; unchecked and light after the next reload. `app-version`: a paragraph that reads exactly `Electron 45.4.1`, the version of the installed `electron` package, and the console line `reference app ready` the page logs only after the main process answered; after `reload` the version again.
- One assertion I weighed and kept: `app-version`'s second bullet ("The page asks again and shows it again when it loads again") asserts the version after a `reload`, and the version was on screen before the reload too. It holds because the driver asserts `ok: reload` and a reloaded page starts with an empty `<p id="version">` until the main process answers (the snapshot refs change from `e4` to `f1e4`); the driver does not assert the new refs. The same pattern (a state kept across a reload) is in `dark-mode`, as in #506's accepted `dark-mode`. It is not the refusal or error case of #372-#374 and #506, so I did not change the template for it; the orchestrator decides whether the template should ask a driver to show that a reload happened.
- Review (approve, two findings, both answered `wontfix` because the folder may not be edited by hand and a template sentence is the orchestrator's call): (minor) the post-reload assertions in `dark-mode` and `app-version` check a state already on screen before the reload, so only the CLI's `ok: reload` shows that the page loaded again (the point above); (nit) `app-version` snapshots right after `reload` without waiting for the main process's answer, which the page fills after a top-level `await`, so it relies on timing; it passed in every drive so far (the cold agent's record, my scratch and worktree drives, the reviewer's two). A fix for either would be a sentence in the generator (`SKILL.md` step 3, or `references/electron.md` on `reload`) and a new cold run.
- What the agent knew beyond the template: nothing about the app from me or from this repository; it read only the copy, the installed generator and the CLI's `--help`. By its own account it ran the copy's `pnpm run smoke` and read `smoke.mjs` for the flows, started the app by hand for the interview, and stopped that instance with `kill` on its three PIDs, found by its profile path; it briefly wrote a log file and a profile-path file into `/tmp/aletha-508-scratch/` and a temp profile under the system temp folder, outside the copy, and deleted all three. General JavaScript only otherwise (a regex-escape helper).
- Leftovers: none. Before the cold run I listed `~/Library/Application Support/` and the system temp folder and the Electron processes; after the cold run, after my scratch drives and after my worktree drives, no process of either app copy ran, no new folder was in `~/Library/Application Support/` and none in the system temp folder. So nothing was cleaned up, by pid or by path. Each drive's session ended with `closed: session … was not open`, as `references/electron.md` says.
- Template sentences changed: none.
- Template points the agent raised that this PR does not change (the orchestrator decides): (1) `SKILL.md` step 2, "in kebab-case and without the name of the organisation or of the framework": whether "Aletha" in the window title is the organisation (it chose `reference-app`, as both #506 agents did); (2) the intro, "`aletha` below is the Aletha CLI as this repository runs it (through its package manager, or by path)": what to write when the repository does not run the CLI itself (it wrote bare `aletha`); (3) step 4.2, "Break one thing on purpose once (move the build away)": the app has no build (it moved `node_modules/electron/path.txt`); (4) step 4.1, the formatter: a comment in `renderer.js` mentions this repository's linting, and it ran nothing because only configuration inside the copy counts; (5) step 3, "It asserts a state the action itself produced": no word on a feature whose state comes from loading the page (`app-version`); (6) step 4.4, "and that nothing the launch started still runs": no command named (it used `ps` and `aletha verify cleanup --dry-run`); (7) `SKILL.md` step 2, `Cleanup`, "and that evidence is never removed" against `references/web.md`'s "the command that removes it once nobody needs its files" (it wrote both); (8) step 4.6, "Commit the skill folder": whether the `.gitignore` line `web.md` asks for is committed too; (9) step 2, `Evidence`, "how to capture a drive as a proof": the generator names no command; the skeleton's `aletha evidence run` was kept but not run.
- Deviations from #506's brief, which the brief below otherwise repeats word for word with the path and the app's folder changed: "one web app" became "one app" (an Electron app is no web app, and the brief gives no facts about the app), and the forbidden issues and PRs are #372, #373, #374, #495, #504, #506, #507 and #508 (this ticket and its two siblings added, as the ticket asks).
- The ticket's step 3 was tightened before `start` to the method of #506 (a defect is fixed in the template and generated again); no template change was needed, so the Scope stayed as it was. The ticket's draft exception was removed before `start`, because #504 (PR #512) measured that `reload`, `style`, `perf` and `metrics` all work on an attached app.
- The brief to the generating agent, verbatim (sent as the task; the context field held "See the task."):

```text
You generate a verification skill for one app, using only an installed generator skill.

- The app is a scratch copy at `/tmp/aletha-508-scratch/electron` (a git repository; its dependencies are installed). Work only there.
- The CLI the generator calls `aletha` is `node /Users/alexanderbiermann/Develop/trellis-worktrees/508/packages/cli/src/bin.ts`: wherever the text says `aletha …`, run that command line instead.
- Follow `/tmp/aletha-508-scratch/electron/.agents/skills/create-verification-skill/SKILL.md` literally, from step 1 to its end, for this app. Drive every feature with `aletha verify drive <feature> --record`.
- You may read only the copy (including the installed generator under `.agents/skills/create-verification-skill/`). Do not read, in the Aletha checkout (`/Users/alexanderbiermann/Develop/trellis*`) or on GitHub: `fixtures/verify-generated/**`; `.agents/skills/verify-aletha/**`; `docs/architecture/drive.md` and `docs/architecture/reference-fixtures.md`; the issues and PRs #372, #373, #374, #495, #504, #506, #507 and #508. Do not read the CLI's source code either: only run the command line above (its `--help` output is fine).
- Change nothing outside `/tmp/aletha-508-scratch/electron`.

Report, in this order:
1. The path of the skill folder you wrote and the list of its files.
2. The output of `aletha verify lint <skill folder> --require-verified`, and of each `aletha verify drive <feature> --record` run (last run per feature, complete).
3. Every place where the generator's text led you wrong or left you guessing: the sentence, quoted verbatim, with the file and step, what you did, and what it should have said.
4. Anything you knew or used beyond the generator's text and the copy.
5. How many passes it took (drives that failed before passing, and why).
```

- My re-drives without `--record`: in the scratch copy (`verify drive <feature>` there, each exit 0 and `verify drive <feature>: ok`; `verify lint … --require-verified` printed `verify lint ok: verify-reference-app (4 feature(s), 4 verified)`), and in this worktree against the real fixture path after its install and Electron's binary (`verify lint` the same, `verify doctor` printed `verify doctor ok: verify-reference-app (4 feature(s))`, `pnpm exec eslint fixtures/verify-generated --max-warnings 0` exit 0). The scratch transcripts differ from the worktree ones only in the temp profile path, the DevTools port, the app's root path and the session suffix (`a2d223ca` there, `20c39930` here). The worktree drives, complete (`node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron`, each exit 0; trailing blanks of output lines dropped):

```text
## start pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-ScGTuM
| $ electron . --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-ScGTuM
|
| DevTools listening on ws://127.0.0.1:54279/devtools/browser/87ec1af7-6e69-4c07-9404-8799e81fb3f4
ready
## attach to the app
$ aletha drive web attach <url> --session verify-reference-app-app-version-20c39930
| attached: <url> (session verify-reference-app-app-version-20c39930)
exit 0
## the window shows the installed Electron version
$ aletha drive web snapshot --session verify-reference-app-app-version-20c39930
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
## the page finished asking the main process
$ aletha drive web console info --session verify-reference-app-app-version-20c39930
| Total messages: 1 (Errors: 0, Warnings: 0)
|
| [INFO] reference app ready @ file:///Users/alexanderbiermann/Develop/trellis-worktrees/508/fixtures/reference/electron/renderer.js:39
exit 0
## load the page again
$ aletha drive web reload --session verify-reference-app-app-version-20c39930
| ok: reload
exit 0
## the page asks again and shows the version after the reload
$ aletha drive web snapshot --session verify-reference-app-app-version-20c39930
| - main [ref=f1e2]:
|   - heading "Aletha reference app" [level=1] [ref=f1e3]
|   - paragraph [ref=f1e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=f1e5]'
|   - region "Todos" [ref=f1e6]:
|     - heading "Todos" [level=2] [ref=f1e7]
|     - generic [ref=f1e8]:
|       - text: New todo
|       - textbox "New todo" [ref=f1e9]
|       - button "Add" [ref=f1e10]
|     - list
|   - generic [ref=f1e11]:
|     - checkbox "Dark mode" [ref=f1e12]
|     - text: Dark mode
exit 0
## capture the window
$ aletha drive web screenshot --name app-version --session verify-reference-app-app-version-20c39930
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-app-version-20c39930/app-version.png
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-app-version-20c39930
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-ScGTuM
| /Users/alexanderbiermann/Develop/trellis-worktrees/508/fixtures/reference/electron/node_modules/.pnpm/electron@45.4.1/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron exited with signal SIGTERM
| [ELIFECYCLE] Command failed with exit code 1.
exit 1
## close the browser session
$ aletha drive web close --session verify-reference-app-app-version-20c39930
| closed: session verify-reference-app-app-version-20c39930 was not open
exit 0
verify drive app-version: ok
## start pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-4z2p3d
| $ electron . --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-4z2p3d
|
| DevTools listening on ws://127.0.0.1:54307/devtools/browser/a3c94df5-c951-4642-9f31-1eef19991551
ready
## attach to the app
$ aletha drive web attach <url> --session verify-reference-app-counter-20c39930
| attached: <url> (session verify-reference-app-counter-20c39930)
exit 0
## the counter starts at 0
$ aletha drive web snapshot --session verify-reference-app-counter-20c39930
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
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-20c39930
| ok: click role=button[name=/^Count: /]
exit 0
## the counter shows 1
$ aletha drive web snapshot --session verify-reference-app-counter-20c39930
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
## click the counter again
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-20c39930
| ok: click role=button[name=/^Count: /]
exit 0
## the counter shows 2
$ aletha drive web snapshot --session verify-reference-app-counter-20c39930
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
## capture the counter at 2
$ aletha drive web screenshot --name counter-2 --session verify-reference-app-counter-20c39930
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-counter-20c39930/counter-2.png
exit 0
## load the page again
$ aletha drive web reload --session verify-reference-app-counter-20c39930
| ok: reload
exit 0
## the counter starts over at 0
$ aletha drive web snapshot --session verify-reference-app-counter-20c39930
| - main [ref=f1e2]:
|   - heading "Aletha reference app" [level=1] [ref=f1e3]
|   - paragraph [ref=f1e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=f1e5]'
|   - region "Todos" [ref=f1e6]:
|     - heading "Todos" [level=2] [ref=f1e7]
|     - generic [ref=f1e8]:
|       - text: New todo
|       - textbox "New todo" [ref=f1e9]
|       - button "Add" [ref=f1e10]
|     - list
|   - generic [ref=f1e11]:
|     - checkbox "Dark mode" [ref=f1e12]
|     - text: Dark mode
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-counter-20c39930
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-4z2p3d
| /Users/alexanderbiermann/Develop/trellis-worktrees/508/fixtures/reference/electron/node_modules/.pnpm/electron@45.4.1/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron exited with signal SIGTERM
| [ELIFECYCLE] Command failed with exit code 1.
exit 1
## close the browser session
$ aletha drive web close --session verify-reference-app-counter-20c39930
| closed: session verify-reference-app-counter-20c39930 was not open
exit 0
verify drive counter: ok
## start pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-hTGdUU
| $ electron . --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-hTGdUU
|
| DevTools listening on ws://127.0.0.1:54346/devtools/browser/052d7b95-f0cc-4185-bfdc-56e6274c4879
ready
## attach to the app
$ aletha drive web attach <url> --session verify-reference-app-dark-mode-20c39930
| attached: <url> (session verify-reference-app-dark-mode-20c39930)
exit 0
## dark mode starts off
$ aletha drive web snapshot --session verify-reference-app-dark-mode-20c39930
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
## the page's background-color while dark mode is off
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-20c39930
| rgb(255, 255, 255)
exit 0
## the page's color while dark mode is off
$ aletha drive web style html color --session verify-reference-app-dark-mode-20c39930
| rgb(26, 26, 26)
exit 0
## switch dark mode on
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode-20c39930
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is checked
$ aletha drive web snapshot --session verify-reference-app-dark-mode-20c39930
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
## the page's background-color after switching dark mode on
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-20c39930
| rgb(26, 26, 26)
exit 0
## the page's color after switching dark mode on
$ aletha drive web style html color --session verify-reference-app-dark-mode-20c39930
| rgb(240, 240, 240)
exit 0
## capture the dark page
$ aletha drive web screenshot --name dark-mode-on --session verify-reference-app-dark-mode-20c39930
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-dark-mode-20c39930/dark-mode-on.png
exit 0
## load the page again
$ aletha drive web reload --session verify-reference-app-dark-mode-20c39930
| ok: reload
exit 0
## the box is still checked after the reload
$ aletha drive web snapshot --session verify-reference-app-dark-mode-20c39930
| - main [ref=f1e2]:
|   - heading "Aletha reference app" [level=1] [ref=f1e3]
|   - paragraph [ref=f1e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=f1e5]'
|   - region "Todos" [ref=f1e6]:
|     - heading "Todos" [level=2] [ref=f1e7]
|     - generic [ref=f1e8]:
|       - text: New todo
|       - textbox "New todo" [ref=f1e9]
|       - button "Add" [ref=f1e10]
|     - list
|   - generic [ref=f1e11]:
|     - checkbox "Dark mode" [checked] [ref=f1e12]
|     - text: Dark mode
exit 0
## the page's background-color after the reload with dark mode on
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-20c39930
| rgb(26, 26, 26)
exit 0
## the page's color after the reload with dark mode on
$ aletha drive web style html color --session verify-reference-app-dark-mode-20c39930
| rgb(240, 240, 240)
exit 0
## switch dark mode off
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode-20c39930
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is unchecked
$ aletha drive web snapshot --session verify-reference-app-dark-mode-20c39930
| - main [ref=f1e2]:
|   - heading "Aletha reference app" [level=1] [ref=f1e3]
|   - paragraph [ref=f1e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=f1e5]'
|   - region "Todos" [ref=f1e6]:
|     - heading "Todos" [level=2] [ref=f1e7]
|     - generic [ref=f1e8]:
|       - text: New todo
|       - textbox "New todo" [ref=f1e9]
|       - button "Add" [ref=f1e10]
|     - list
|   - generic [ref=f1e11]:
|     - checkbox "Dark mode" [active] [ref=f1e12]
|     - text: Dark mode
exit 0
## the page's background-color after switching dark mode off
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-20c39930
| rgb(255, 255, 255)
exit 0
## the page's color after switching dark mode off
$ aletha drive web style html color --session verify-reference-app-dark-mode-20c39930
| rgb(26, 26, 26)
exit 0
## load the page again
$ aletha drive web reload --session verify-reference-app-dark-mode-20c39930
| ok: reload
exit 0
## the box is still unchecked after the reload
$ aletha drive web snapshot --session verify-reference-app-dark-mode-20c39930
| - main [ref=f2e2]:
|   - heading "Aletha reference app" [level=1] [ref=f2e3]
|   - paragraph [ref=f2e4]: Electron 45.4.1
|   - 'button "Count: 0" [ref=f2e5]'
|   - region "Todos" [ref=f2e6]:
|     - heading "Todos" [level=2] [ref=f2e7]
|     - generic [ref=f2e8]:
|       - text: New todo
|       - textbox "New todo" [ref=f2e9]
|       - button "Add" [ref=f2e10]
|     - list
|   - generic [ref=f2e11]:
|     - checkbox "Dark mode" [ref=f2e12]
|     - text: Dark mode
exit 0
## the page's background-color after the reload with dark mode off
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-20c39930
| rgb(255, 255, 255)
exit 0
## the page's color after the reload with dark mode off
$ aletha drive web style html color --session verify-reference-app-dark-mode-20c39930
| rgb(26, 26, 26)
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-dark-mode-20c39930
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-hTGdUU
| /Users/alexanderbiermann/Develop/trellis-worktrees/508/fixtures/reference/electron/node_modules/.pnpm/electron@45.4.1/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron exited with signal SIGTERM
| [ELIFECYCLE] Command failed with exit code 1.
exit 1
## close the browser session
$ aletha drive web close --session verify-reference-app-dark-mode-20c39930
| closed: session verify-reference-app-dark-mode-20c39930 was not open
exit 0
verify drive dark-mode: ok
## start pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-k9blvg
| $ electron . --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-k9blvg
|
| DevTools listening on ws://127.0.0.1:54422/devtools/browser/7aacc799-12e3-4c5d-87b6-57c331e93f0c
ready
## attach to the app
$ aletha drive web attach <url> --session verify-reference-app-todos-20c39930
| attached: <url> (session verify-reference-app-todos-20c39930)
exit 0
## the list starts empty, without an alert
$ aletha drive web snapshot --session verify-reference-app-todos-20c39930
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
## add with an empty field
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-20c39930
| ok: click role=button[name="Add"]
exit 0
## an alert asks for a todo
$ aletha drive web snapshot --session verify-reference-app-todos-20c39930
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
|     - alert [ref=e13]: Enter a todo first
|     - list
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## name a todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Buy milk" --session verify-reference-app-todos-20c39930
| ok: fill role=textbox[name="New todo"] Buy milk
exit 0
## add it with Enter
$ aletha drive web press Enter --session verify-reference-app-todos-20c39930
| ok: press Enter
exit 0
## the todo is listed and the alert is gone
$ aletha drive web snapshot --session verify-reference-app-todos-20c39930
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
|     - list [ref=e14]:
|       - listitem [ref=e15]: Buy milk
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## name a second todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Call the plumber" --session verify-reference-app-todos-20c39930
| ok: fill role=textbox[name="New todo"] Call the plumber
exit 0
## add it with the button
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-20c39930
| ok: click role=button[name="Add"]
exit 0
## both todos are listed, in the order they were added
$ aletha drive web snapshot --session verify-reference-app-todos-20c39930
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
|     - list [ref=e14]:
|       - listitem [ref=e15]: Buy milk
|       - listitem [ref=e16]: Call the plumber
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## capture the list
$ aletha drive web screenshot --name todos-added --session verify-reference-app-todos-20c39930
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-todos-20c39930/todos-added.png
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-todos-20c39930
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/var/folders/yp/pwyhv74x7zv1gjf79dn2v0wc0000gn/T/aletha-verify-k9blvg
| /Users/alexanderbiermann/Develop/trellis-worktrees/508/fixtures/reference/electron/node_modules/.pnpm/electron@45.4.1/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron exited with signal SIGTERM
| [ELIFECYCLE] Command failed with exit code 1.
exit 1
## close the browser session
$ aletha drive web close --session verify-reference-app-todos-20c39930
| closed: session verify-reference-app-todos-20c39930 was not open
exit 0
verify drive todos: ok
```

- P7 is captured last as `pnpm gate --phase static` in the worktree, after the review record.

## Untested until merge

- The drives need the fixture's install, Electron's binary and a display; `gate-exec` has neither the fixture install nor network, so it checks only the committed run records (P1, P6) and the text (P2 to P5). All drives ran on macOS: the start under `xvfb-run -a` on Linux is unmeasured until a real Actions run (the `fixtures` job, #375) drives this skill.
