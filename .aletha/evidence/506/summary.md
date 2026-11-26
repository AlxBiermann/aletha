## Summary

The Vite/React reference fixture's generated verify skill was generated again as a whole, from step 1 of the installed `create-verification-skill` generator as it stands after #495 and #504. A fresh agent that knew nothing but a scratch copy of the app and the installed generator wrote it (a cold read); it chose the same name, `verify-reference-app`, found the same three features (`counter`, `todos`, `dark-mode`) and recorded a passing drive for each, so no feature is a draft and no map says any more that a page cannot be loaded again. The folder is committed byte for byte as the agent wrote it. Because a fixture copy has no formatter, `fixtures/verify-generated` is now in `.prettierignore` (a protected file), so this PR waits for your merge.

## Changes

- `fixtures/verify-generated/vite-react/verify-reference-app/` is replaced by the cold run's output: `SKILL.md`, `app.mjs`, three drivers, three maps and three run records (`features/README.md` came out identical); all three features are `verified`.
- `dark-mode` is driven with `aletha drive web reload` and `style` (the setting survives a reload, the page's background colour); `todos` asserts the alert for an empty and a blank todo, adding with the button and with Enter, the order, and the emptied field; `counter` asserts 0, 1 and 3.
- `.prettierignore` gets `fixtures/verify-generated`: this repo's Prettier no longer judges a generated skill, which keeps the cold output byte for byte and its run records current. ESLint still reads it (green on the cold output as it stands).
- `docs/architecture/reference-fixtures.md`, bullet "Generated verify skills": the Vite/React skill was generated again by #506 with all three features verified; the history of `dark-mode` as a draft is gone; `format` no longer reads generated skills, `lint` still does.

## After merge

- To drive the committed skill yourself against the real fixture: `cd fixtures/reference/vite-react && pnpm install --frozen-lockfile --ignore-scripts && pnpm build && cd ../../..`, then `node packages/cli/src/bin.ts verify drive counter --skill fixtures/verify-generated/vite-react/verify-reference-app --root fixtures/reference/vite-react`, the same with `todos` and with `dark-mode`; they end with `verify drive counter: ok`, `verify drive todos: ok` and `verify drive dark-mode: ok`.

## Risks and deviations

- Finding that blocked the gate, decided by the orchestrator (option A): step 4.1 of the generator ("If the repository has a formatter or a linter (in its scripts, its commit hooks or its CI), run it over the skill folder now") is right for a user's repository. A cold run works in a copy of a reference fixture, which has no formatter, so the agent rightly ran none; the output then lands in this repo, whose Prettier (`printWidth` 100) flagged `app.mjs`, `drivers/dark-mode.mjs` and `drivers/todos.mjs`. #372 had formatted by hand with this repo's Prettier outside the generator, which a cold run cannot, and a hand edit would make the run records stale. Hence the `.prettierignore` line. #507 (Next.js) and #508 (Electron) rely on this ignore line. The Next.js and Electron skills already committed (#373, #374) were formatted by hand then and stay as they are.
- What the generating agent knew beyond the template: nothing about the app from me or from this repo. The brief below held: it read only the copy and the installed generator, plus the CLI's `--help` output. By its own account it also used general knowledge: that colour libraries switch colour on with `CI` and off with `NO_COLOR`, that `vite preview --port 0` picks a free port (it tried this by hand), and `ps`, `pkill`, `kill` and `curl` to manage the servers it started by hand while exploring. One more thing went to it besides the brief: the spawn tool's shared context field held only the words "See the task.".
- Passes: one. Every feature passed its first `verify drive <feature> --record`; lint and doctor passed on their first full run. Before the first drive it fixed two mistakes in its own `todos` driver (an alert string holding a ref, a garbled `excludes`). I gave it no help.
- I checked the result without editing it: every `Sub-features` bullet of the three maps against its driver (each one is asserted: counter 0/1/3; todos empty section, alert on empty and on blanks, add by button and by Enter, order, emptied field and gone alert; dark mode unchecked and light, checked and dark, both kept after a reload, light again and kept after a reload). The two maps' remarks that the count and the todos start over after a reload are in `Gotchas`, not under `Sub-features`, and no driver asserts them. `verify lint --require-verified` printed `3 feature(s), 3 verified`; each feature was driven once more without `--record` in the scratch copy (exit 0) and against `fixtures/reference/vite-react` (exit 0, output below); `diff -r` between the scratch folder and the committed folder is empty.
- Where the generator's text left the agent guessing (its eleven points, verbatim sentences quoted; none blocked a verified result, all are for the orchestrator to decide; I would change points 3 and 4 first):
  1. `SKILL.md` step 2: "`<app>` is the name its users know the app by (the title of its page or window, the product's name in the docs), in kebab-case and without the name of the organisation or of the framework": nothing says whether "Aletha" in the title is an organisation; it dropped it.
  2. `SKILL.md` step 2: "Take the data directory from `await ctx.tempDir()`, which the runner removes after the run": should say "if the app keeps data".
  3. `SKILL.md` step 2: "The run has a minimal environment: the path, the home directory, locale and `CI`", and `references/web.md`: "A server in the foreground whose ready line ends with a newline": neither warns that with `CI` set Vite colours its output and splits the URL with colour codes; it found this by trying the command under `env -i PATH HOME CI=1` and added `NO_COLOR: "1"`. Proposed: try the start command in the runner's environment and disable colour (`NO_COLOR=1`) before writing the `ready` pattern.
  4. `references/web.md`, "Handles": "Run `aletha drive web open <url>` and `aletha drive web snapshot` by hand first, with a session name of your own": no supported way to get a URL by hand; it started `pnpm preview` in the background, which step 2 forbids for `launch`, and `pkill -f "vite preview"` missed the real process, so two servers kept running until it killed them by PID.
  5. `references/web.md`, Evidence: "The calls also leave small files of the browser tool there (`page-<time>.yml`, `console-<time>.log`)": `cli.config.json` is missing from the list.
  6. The skeleton's `Evidence`: "Capture a drive as a proof with `aletha evidence run …`, for example `aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`": nothing explains what `P1` is.
  7. The skeleton's `features/README.md`: "No placeholders: no `TODO`, no `TBD`, no angle-bracket markers, no empty sections.": lint accepts angle-bracket markers inside backticks; the README should say so.
  8. `SKILL.md` step 4.6: "Commit the skill folder, the run records `features/*.run.json` included.": silent on the `.gitignore` line and the installed generator folder.
  9. `SKILL.md` step 2, `Doctor`: "the fix for each thing it can report": unclear whether `verify doctor`'s own lint and export checks belong in the section.
  10. `SKILL.md` step 2, `doctor(ctx)`: "the build there and not older than what it was built from": "what it was built from" is not defined.
  11. `SKILL.md` step 3: "`Gotchas` (what surprised you while driving it)": the maps must be written before the first drive.
- Advice for #507 and #508, the same method: the fixture's install and build in the scratch copy before `verify install` (Vite needs `pnpm build`, because the generated doctor checks `dist/`); in the worktree, run the fixture's install and build before the step 5 drives (`pnpm preview` there runs pnpm's dependency check first, harmless); check `pnpm exec eslint fixtures/verify-generated --max-warnings 0` on the cold output right after it lands, before anything else; expect findings 3 and 4 above to bite again on any dev server that colours its output.
- The brief to the generating agent, verbatim (sent as the task; the context field held "See the task."):

```text
You generate a verification skill for one web app, using only an installed generator skill.

- The app is a scratch copy at `/tmp/aletha-506-scratch/vite-react` (a git repository; its dependencies are installed). Work only there.
- The CLI the generator calls `aletha` is `node /Users/alexanderbiermann/Develop/trellis-worktrees/506/packages/cli/src/bin.ts`: wherever the text says `aletha …`, run that command line instead.
- Follow `/tmp/aletha-506-scratch/vite-react/.agents/skills/create-verification-skill/SKILL.md` literally, from step 1 to its end, for this app. Drive every feature with `aletha verify drive <feature> --record`.
- You may read only the copy (including the installed generator under `.agents/skills/create-verification-skill/`). Do not read, in the Aletha checkout (`/Users/alexanderbiermann/Develop/trellis*`) or on GitHub: `fixtures/verify-generated/**`; `.agents/skills/verify-aletha/**`; `docs/architecture/drive.md` and `docs/architecture/reference-fixtures.md`; the issues and PRs #372, #373, #374, #495, #504 and #506. Do not read the CLI's source code either: only run the command line above (its `--help` output is fine).
- Change nothing outside `/tmp/aletha-506-scratch/vite-react`.

Report, in this order:
1. The path of the skill folder you wrote and the list of its files.
2. The output of `aletha verify lint <skill folder> --require-verified`, and of each `aletha verify drive <feature> --record` run (last run per feature, complete).
3. Every place where the generator's text led you wrong or left you guessing: the sentence, quoted verbatim, with the file and step, what you did, and what it should have said.
4. Anything you knew or used beyond the generator's text and the copy.
5. How many passes it took (drives that failed before passing, and why).
```

- The scratch copy was prepared as the ticket says: the tracked files of `fixtures/reference/vite-react/` copied to `/tmp/aletha-506-scratch/vite-react`, `git init`, one commit, `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm build`, then `node packages/cli/src/bin.ts verify install --root /tmp/aletha-506-scratch/vite-react` (`installed: .agents/skills/create-verification-skill (5 files)`). The generating agent also added `.aletha/.cache/` to the copy's `.gitignore` and committed there; that file is not part of the committed output.
- The step 5 drives against the real fixture path, complete output (`node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/vite-react/verify-reference-app --root fixtures/reference/vite-react`, each exit 0):

```text
## start pnpm
$ pnpm preview --host 127.0.0.1 --port 0
| ✓ Lockfile passes supply-chain policies (verified 3d ago)
| Lockfile is up to date, resolution step is skipped
| Already up to date
|
| Done in 250ms using pnpm v11.25.0
| $ vite preview --host 127.0.0.1 --port 0
|   ➜  Local:   <url>
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-counter
| opened: <url> (session verify-reference-app-counter)
exit 0
## the counter starts at 0
$ aletha drive web snapshot --session verify-reference-app-counter
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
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
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter
| ok: click role=button[name=/^Count: /]
exit 0
## one click counts 1
$ aletha drive web snapshot --session verify-reference-app-counter
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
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
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter
| ok: click role=button[name=/^Count: /]
exit 0
## click the counter a third time
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter
| ok: click role=button[name=/^Count: /]
exit 0
## three clicks count 3
$ aletha drive web snapshot --session verify-reference-app-counter
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
|   - 'button "Count: 3" [active] [ref=e15]'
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
## show the counter at 3
$ aletha drive web screenshot --name counter-3 --session verify-reference-app-counter
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-counter/counter-3.png
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-counter
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm preview --host 127.0.0.1 --port 0
| [ELIFECYCLE] Command failed.
killed by SIGTERM
## close the browser session
$ aletha drive web close --session verify-reference-app-counter
| closed: session verify-reference-app-counter
exit 0
verify drive counter: ok
## start pnpm
$ pnpm preview --host 127.0.0.1 --port 0
| $ vite preview --host 127.0.0.1 --port 0
|   ➜  Local:   <url>
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-todos
| opened: <url> (session verify-reference-app-todos)
exit 0
## the list starts empty, without an alert
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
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
## add with the field empty
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos
| ok: click role=button[name="Add"]
exit 0
## the empty todo is refused with an alert
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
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
## type blanks only
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "   " --session verify-reference-app-todos
| ok: fill role=textbox[name="New todo"]
exit 0
## add the blanks
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos
| ok: click role=button[name="Add"]
exit 0
## blanks only are refused as well
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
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
## name the first todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Buy milk" --session verify-reference-app-todos
| ok: fill role=textbox[name="New todo"] Buy milk
exit 0
## add it with the Add button
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos
| ok: click role=button[name="Add"]
exit 0
## the first todo is listed, the field is empty, the alert gone
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [ref=e9]
|       - button "Add" [active] [ref=e10]
|     - list [ref=e14]:
|       - listitem [ref=e15]: Buy milk
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## name the second todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Walk the dog" --session verify-reference-app-todos
| ok: fill role=textbox[name="New todo"] Walk the dog
exit 0
## add it with Enter
$ aletha drive web press Enter --session verify-reference-app-todos
| ok: press Enter
exit 0
## both todos are listed in the order they were added
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
|   - 'button "Count: 0" [ref=e5]'
|   - region "Todos" [ref=e6]:
|     - heading "Todos" [level=2] [ref=e7]
|     - generic [ref=e8]:
|       - text: New todo
|       - textbox "New todo" [active] [ref=e9]
|       - button "Add" [ref=e10]
|     - list [ref=e14]:
|       - listitem [ref=e15]: Buy milk
|       - listitem [ref=e16]: Walk the dog
|   - generic [ref=e11]:
|     - checkbox "Dark mode" [ref=e12]
|     - text: Dark mode
exit 0
## show the list
$ aletha drive web screenshot --name todos-two --session verify-reference-app-todos
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-todos/todos-two.png
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-todos
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm preview --host 127.0.0.1 --port 0
| [ELIFECYCLE] Command failed.
killed by SIGTERM
## close the browser session
$ aletha drive web close --session verify-reference-app-todos
| closed: session verify-reference-app-todos
exit 0
verify drive todos: ok
## start pnpm
$ pnpm preview --host 127.0.0.1 --port 0
| $ vite preview --host 127.0.0.1 --port 0
|   ➜  Local:   <url>
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-dark-mode
| opened: <url> (session verify-reference-app-dark-mode)
exit 0
## dark mode starts off
$ aletha drive web snapshot --session verify-reference-app-dark-mode
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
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
## the page starts light
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(255, 255, 255)
exit 0
## turn dark mode on
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the checkbox is checked
$ aletha drive web snapshot --session verify-reference-app-dark-mode
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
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
## the page is dark
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(26, 26, 26)
exit 0
## show the dark page
$ aletha drive web screenshot --name dark-mode-on --session verify-reference-app-dark-mode
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-dark-mode/dark-mode-on.png
exit 0
## load the page again
$ aletha drive web reload --session verify-reference-app-dark-mode
| ok: reload
exit 0
## dark mode is still on after the reload
$ aletha drive web snapshot --session verify-reference-app-dark-mode
| - main [ref=f1e3]:
|   - heading "Aletha reference app" [level=1] [ref=f1e4]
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
## the page is still dark after the reload
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(26, 26, 26)
exit 0
## turn dark mode off
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the checkbox is unchecked
$ aletha drive web snapshot --session verify-reference-app-dark-mode
| - main [ref=f1e3]:
|   - heading "Aletha reference app" [level=1] [ref=f1e4]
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
## the page is light again
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(255, 255, 255)
exit 0
## load the page once more
$ aletha drive web reload --session verify-reference-app-dark-mode
| ok: reload
exit 0
## dark mode stays off after the reload
$ aletha drive web snapshot --session verify-reference-app-dark-mode
| - main [ref=f2e3]:
|   - heading "Aletha reference app" [level=1] [ref=f2e4]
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
## the page stays light after the reload
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(255, 255, 255)
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-dark-mode
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm preview --host 127.0.0.1 --port 0
| [ELIFECYCLE] Command failed.
killed by SIGTERM
## close the browser session
$ aletha drive web close --session verify-reference-app-dark-mode
| closed: session verify-reference-app-dark-mode
exit 0
verify drive dark-mode: ok
```

(Trailing blanks of three output lines are dropped above; otherwise verbatim.)

## Untested until merge

- The drives need the fixture's install, its build and a browser; `gate-exec` has neither the fixture install nor network, so it checks only the committed run records (P1, P4) and the text (P2, P3). No Linux runner has driven this skill.
