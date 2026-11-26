## Summary

The Vite/React reference fixture's generated verify skill was generated again as a whole, from step 1 of the installed `create-verification-skill` generator, by fresh agents that knew nothing but a scratch copy of the app and the installed generator (cold reads). The first cold run left one assertion that proved nothing, so this PR also fixes the generator's text and commits the output of a second cold run with a new agent: `verify-reference-app` with `counter`, `todos` and `dark-mode`, all three verified with a recorded run; no map says any more that a page cannot be loaded again. Because a fixture copy has no formatter, `fixtures/verify-generated` is now in `.prettierignore` (a protected file), so this PR waits for your merge.

## Changes

- `fixtures/verify-generated/vite-react/verify-reference-app/` is replaced by the second cold run's output, byte for byte: `SKILL.md`, `app.mjs`, three drivers, three maps, three run records (`features/README.md` came out identical); all three features are `verified`.
- The generator's `SKILL.md` (list "What a good driver does") gets: "It asserts a state the action itself produced: if what you assert (an alert, an error text, a checked box) is already on screen before the action, first reach a state without it (a fresh page, or after an action that clears it), or the assertion proves nothing."
- The generator's `references/web.md` (Evidence) names `cli.config.json` among the files a browser session leaves in its output directory; only the timestamped ones add up.
- `.prettierignore` gets `fixtures/verify-generated`: this repo's Prettier no longer judges a generated skill, which keeps the cold output byte for byte and its run records current. ESLint still reads it (green on the cold output as it stands).
- `docs/architecture/reference-fixtures.md`, bullet "Generated verify skills": the Vite/React skill was generated again by #506 after #504 and this PR's template fix, all three features verified; the history of `dark-mode` as a draft is gone; `format` no longer reads generated skills, `lint` still does.
- The feature map `verify-install` of this repo's own skill names the two template changes; its feature was driven again (`drive verify-install: ok`).

## After merge

- To drive the committed skill yourself against the real fixture: `cd fixtures/reference/vite-react && pnpm install --frozen-lockfile --ignore-scripts && pnpm build && cd ../../..`, then `node packages/cli/src/bin.ts verify drive counter --skill fixtures/verify-generated/vite-react/verify-reference-app --root fixtures/reference/vite-react`, the same with `todos` and with `dark-mode`; they end with `verify drive counter: ok`, `verify drive todos: ok` and `verify drive dark-mode: ok`.

## Risks and deviations

- Formatter finding, decided by the orchestrator: step 4.1 of the generator ("If the repository has a formatter or a linter (in its scripts, its commit hooks or its CI), run it over the skill folder now") is right for a user's repository. A cold run works in a copy of a reference fixture, which has no formatter, so the agent rightly ran none; the output then lands in this repo, whose Prettier (`printWidth` 100) flagged `app.mjs` and two drivers. #372 had formatted by hand with this repo's Prettier outside the generator, which a cold run cannot, and a hand edit would make the run records stale. Hence the `.prettierignore` line. #507 (Next.js) and #508 (Electron) rely on this ignore line. The Next.js and Electron skills already committed (#373, #374) were formatted by hand then and stay as they are.
- Two cold runs, each by a new fresh agent with the identical brief below, each in a fresh scratch copy at the same path (the first copy was deleted before the second was made, so the brief needed no change), each one pass (every feature passed its first `--record` drive).
- First run: `verify-reference-app`, the same three features, all verified. The review found the `todos` bullet "Adding a field that holds only blanks is refused the same way." half proven: its driver clicked `Add` on blanks while the alert from the earlier empty click was still on screen (the app never clears it on input), so `includes: [ALERT]` would also pass if blanks were refused without the alert. Without the new template sentence nothing told the agent that a state already on screen proves nothing. The output was committed once (commit `6e5d109`) and then replaced as a whole.
- Second run, after the template fix: the `todos` driver now submits the empty field and asserts the alert, then reloads to clear it, asserts "no alert after the reload", fills three blanks, clicks `Add` and asserts the alert again and no list item; its map's `Gotchas` explains why it reloads. The new agent also checks `color` beside `background-color` in `dark-mode`, all four counts in `counter`, and launches with `pnpm preview --host 127.0.0.1 --port 0 --strictPort` without `NO_COLOR`.
- I checked the second result without editing it: every `Sub-features` bullet against its driver. `counter`: `Count: 0` on a fresh page; 1, 2, 3 after each click, each time without the previous count. `dark-mode`: unchecked and light (`html` background and text colour, compared exactly) on a fresh page; checked and dark; both kept after a reload; unchecked and light again and kept after the next reload. `todos`: empty list and no alert on a fresh page; alert and no item after an empty submit; after a reload without alert, alert and no item after a blank submit; `Enter` adds `Buy milk` as the only item, empties the field (read from the textbox line) and removes the alert; `Add` appends `Walk dog` after it (list read from the `listitem` lines). The maps' remarks that the count and the list start over after a reload are in `Gotchas` and say they are not driven. `verify lint --require-verified` printed `3 feature(s), 3 verified`; each feature was driven once more without `--record` in the scratch copy (exit 0) and against `fixtures/reference/vite-react` (exit 0, output below); `diff -r` between the scratch folder and the committed folder is empty; ESLint on the folder exits 0.
- What the agents knew beyond the template: nothing about the app from me or from this repo; both read only the copy, the installed generator and the CLI's `--help`. By their own account they used general knowledge: the first, that colour libraries colour output when `CI` is set and stop with `NO_COLOR`; the second, how pnpm 11 passes `--` to a script; both started the preview server by hand while exploring and used `ps`/`pgrep`/`kill`. The spawn tool's shared context field held only "See the task.".
- Template points the agents reported that this PR does not change (the orchestrator decides): (1) `SKILL.md` step 2, "`<app>` is the name its users know the app by (…), in kebab-case and without the name of the organisation or of the framework": both had to guess whether "Aletha" is an organisation (both chose `reference-app`); (2) step 2, "Take the data directory from `await ctx.tempDir()`, which the runner removes after the run": reads as a must for an app without data; (3) step 2 and `references/web.md`, "Handles", "Run `aletha drive web open <url>` and `aletha drive web snapshot` by hand first": no supported way to get a URL by hand, both started the server in the background and the first left two running until it killed them by PID; I found no true sentence to write for today and left it; (4) the first agent's `NO_COLOR` point ("The run has a minimal environment: the path, the home directory, locale and `CI`"): I could not reproduce it with the CLI (the first agent's skill without `NO_COLOR` passed `verify drive counter` in a separate copy, ready line matched), so the template is unchanged there; (5) the example's `npm run seed -- --data` pattern misleads with pnpm 11, which hands `--` on to vite (second agent); (6) step 4.6, "Commit the skill folder, the run records `features/*.run.json` included.": silent on the `.gitignore` line and the generator folder; (7) the skeleton's `aletha evidence run P1 …` line does not say what `P1` is; (8) "the build there and not older than what it was built from" does not define the inputs; (9) `ctx.start`'s default `cwd` and how `ready` is matched are not stated; (10) the skeleton README's "no angle-bracket markers" while lint accepts them inside backticks; (11) `Gotchas` "what surprised you while driving it" must be written before the first drive.
- Advice for #507 and #508, the same method: prepare the scratch copy with the fixture's install and its build (the generated doctor checks the build); keep the scratch path fixed so a second run's brief stays word for word; run `pnpm exec eslint fixtures/verify-generated --max-warnings 0` on the cold output right after it lands; check each refusal case in particular for an assertion that was already true before its action; in the worktree, run the fixture's install and build before the drives.
- The brief to both generating agents, verbatim (sent as the task; the context field held "See the task."):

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

- Each scratch copy was prepared as the ticket says: the tracked files of `fixtures/reference/vite-react/` copied to `/tmp/aletha-506-scratch/vite-react`, `git init`, one commit, `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm build`, then `node packages/cli/src/bin.ts verify install --root /tmp/aletha-506-scratch/vite-react` (`installed: .agents/skills/create-verification-skill (5 files)`; for the second run `diff -r` against the branch's template was empty). Both agents also added `.aletha/.cache/` to the copy's `.gitignore`; that file is not part of the committed output.
- The step 5 drives of the committed (second) skill against the real fixture path, complete output (`node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/vite-react/verify-reference-app --root fixtures/reference/vite-react`, each exit 0; trailing blanks of output lines dropped):

```text
## start pnpm
$ pnpm preview --host 127.0.0.1 --port 0 --strictPort
| $ vite preview --host 127.0.0.1 --port 0 --strictPort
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
## click the counter (1)
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter
| ok: click role=button[name=/^Count: /]
exit 0
## the counter reads 1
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
## click the counter (2)
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter
| ok: click role=button[name=/^Count: /]
exit 0
## the counter reads 2
$ aletha drive web snapshot --session verify-reference-app-counter
| - main [ref=e3]:
|   - heading "Aletha reference app" [level=1] [ref=e4]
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
## click the counter (3)
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter
| ok: click role=button[name=/^Count: /]
exit 0
## the counter reads 3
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
## screenshot of the count 3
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
$ pnpm preview --host 127.0.0.1 --port 0 --strictPort
| [ELIFECYCLE] Command failed.
killed by SIGTERM
## close the browser session
$ aletha drive web close --session verify-reference-app-counter
| closed: session verify-reference-app-counter
exit 0
verify drive counter: ok
## start pnpm
$ pnpm preview --host 127.0.0.1 --port 0 --strictPort
| $ vite preview --host 127.0.0.1 --port 0 --strictPort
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
## submit the empty field
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos
| ok: click role=button[name="Add"]
exit 0
## the alert is shown and nothing was added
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
## reload to clear the alert
$ aletha drive web reload --session verify-reference-app-todos
| ok: reload
exit 0
## no alert after the reload
$ aletha drive web snapshot --session verify-reference-app-todos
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
|     - checkbox "Dark mode" [ref=f1e12]
|     - text: Dark mode
exit 0
## fill only blanks
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "   " --session verify-reference-app-todos
| ok: fill role=textbox[name="New todo"]
exit 0
## submit the blanks
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos
| ok: click role=button[name="Add"]
exit 0
## the alert is shown again and nothing was added
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=f1e3]:
|   - heading "Aletha reference app" [level=1] [ref=f1e4]
|   - 'button "Count: 0" [ref=f1e5]'
|   - region "Todos" [ref=f1e6]:
|     - heading "Todos" [level=2] [ref=f1e7]
|     - generic [ref=f1e8]:
|       - text: New todo
|       - textbox "New todo" [ref=f1e9]
|       - button "Add" [active] [ref=f1e10]
|     - alert [ref=f1e13]: Enter a todo first
|     - list
|   - generic [ref=f1e11]:
|     - checkbox "Dark mode" [ref=f1e12]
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
## the todo is listed, the field emptied, the alert gone
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=f1e3]:
|   - heading "Aletha reference app" [level=1] [ref=f1e4]
|   - 'button "Count: 0" [ref=f1e5]'
|   - region "Todos" [ref=f1e6]:
|     - heading "Todos" [level=2] [ref=f1e7]
|     - generic [ref=f1e8]:
|       - text: New todo
|       - textbox "New todo" [active] [ref=f1e9]
|       - button "Add" [ref=f1e10]
|     - list [ref=f1e14]:
|       - listitem [ref=f1e15]: Buy milk
|   - generic [ref=f1e11]:
|     - checkbox "Dark mode" [ref=f1e12]
|     - text: Dark mode
exit 0
## name a second todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Walk dog" --session verify-reference-app-todos
| ok: fill role=textbox[name="New todo"] Walk dog
exit 0
## add it with the button
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos
| ok: click role=button[name="Add"]
exit 0
## both todos are listed in the order of adding
$ aletha drive web snapshot --session verify-reference-app-todos
| - main [ref=f1e3]:
|   - heading "Aletha reference app" [level=1] [ref=f1e4]
|   - 'button "Count: 0" [ref=f1e5]'
|   - region "Todos" [ref=f1e6]:
|     - heading "Todos" [level=2] [ref=f1e7]
|     - generic [ref=f1e8]:
|       - text: New todo
|       - textbox "New todo" [ref=f1e9]
|       - button "Add" [active] [ref=f1e10]
|     - list [ref=f1e14]:
|       - listitem [ref=f1e15]: Buy milk
|       - listitem [ref=f1e16]: Walk dog
|   - generic [ref=f1e11]:
|     - checkbox "Dark mode" [ref=f1e12]
|     - text: Dark mode
exit 0
## screenshot of the two todos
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
$ pnpm preview --host 127.0.0.1 --port 0 --strictPort
| [ELIFECYCLE] Command failed.
killed by SIGTERM
## close the browser session
$ aletha drive web close --session verify-reference-app-todos
| closed: session verify-reference-app-todos
exit 0
verify drive todos: ok
## start pnpm
$ pnpm preview --host 127.0.0.1 --port 0 --strictPort
| $ vite preview --host 127.0.0.1 --port 0 --strictPort
|   ➜  Local:   <url>
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-dark-mode
| opened: <url> (session verify-reference-app-dark-mode)
exit 0
## the box is unchecked (fresh page)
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
## html background-color is rgb(255, 255, 255) (fresh page)
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(255, 255, 255)
exit 0
## html color is rgb(26, 26, 26) (fresh page)
$ aletha drive web style html color --session verify-reference-app-dark-mode
| rgb(26, 26, 26)
exit 0
## switch dark mode on
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is checked (after checking)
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
## html background-color is rgb(26, 26, 26) (after checking)
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(26, 26, 26)
exit 0
## html color is rgb(240, 240, 240) (after checking)
$ aletha drive web style html color --session verify-reference-app-dark-mode
| rgb(240, 240, 240)
exit 0
## screenshot of dark mode
$ aletha drive web screenshot --name dark-mode-on --session verify-reference-app-dark-mode
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-dark-mode/dark-mode-on.png
exit 0
## reload with dark mode on
$ aletha drive web reload --session verify-reference-app-dark-mode
| ok: reload
exit 0
## the box is checked (after reload)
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
## html background-color is rgb(26, 26, 26) (after reload)
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(26, 26, 26)
exit 0
## html color is rgb(240, 240, 240) (after reload)
$ aletha drive web style html color --session verify-reference-app-dark-mode
| rgb(240, 240, 240)
exit 0
## switch dark mode off
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is unchecked (after unchecking)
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
## html background-color is rgb(255, 255, 255) (after unchecking)
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(255, 255, 255)
exit 0
## html color is rgb(26, 26, 26) (after unchecking)
$ aletha drive web style html color --session verify-reference-app-dark-mode
| rgb(26, 26, 26)
exit 0
## reload with dark mode off
$ aletha drive web reload --session verify-reference-app-dark-mode
| ok: reload
exit 0
## the box is unchecked (after the second reload)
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
## html background-color is rgb(255, 255, 255) (after the second reload)
$ aletha drive web style html background-color --session verify-reference-app-dark-mode
| rgb(255, 255, 255)
exit 0
## html color is rgb(26, 26, 26) (after the second reload)
$ aletha drive web style html color --session verify-reference-app-dark-mode
| rgb(26, 26, 26)
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-dark-mode
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm preview --host 127.0.0.1 --port 0 --strictPort
| [ELIFECYCLE] Command failed.
killed by SIGTERM
## close the browser session
$ aletha drive web close --session verify-reference-app-dark-mode
| closed: session verify-reference-app-dark-mode
exit 0
verify drive dark-mode: ok
```

- P5 is captured last as `pnpm gate --phase static` in the worktree, after the review record.

## Untested until merge

- The drives need the fixture's install, its build and a browser; `gate-exec` has neither the fixture install nor network, so it checks only the committed run records (P1, P4) and the text (P2, P3). No Linux runner has driven this skill.
