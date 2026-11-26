## Summary

The Next.js reference fixture's generated verify skill was generated again as a whole, from step 1 of the installed `create-verification-skill` generator, by fresh agents that knew only a scratch copy of the app and the installed generator (cold runs). All four features it found, `counter`, `todos`, `dark-mode` and the route handler `health`, are now verified with a recorded run; `dark-mode` is no longer a draft and is driven over a reload with the page's computed colours. Two generator sentences changed: the rule "assert a state the action itself produced" now allows a state that is promised to survive the action (a reload), and the Next.js reference says how to drive a state that equals the server's default after a reload, which the first cold run had cut from `dark-mode`. Only agent paths change.

## Changes

- `fixtures/verify-generated/next/verify-reference-app/` is replaced by the second cold run's output, byte for byte: `SKILL.md`, `app.mjs`, four drivers, four maps and four run records (`features/dark-mode.run.json` is new; `features/README.md` came out identical); all four features are `verified`.
- The generator's `SKILL.md` (list "What a good driver does"), the bullet from #516 gets: "The exception is a promise that a state survives the action, as a setting after a reload: there the state is on screen before the action by design, and the driver asserts it again after the action."
- The generator's `references/next.md` (bullet on what a component reads only in the browser): a state that differs from the server's default is asserted with the loop of snapshots; a state that equals it (a box left unchecked, which must also survive a reload) is driven too, after an action only the browser's code answers and its asserted result; measured: an app that did not store the unchecked state showed the box checked again after a reload and such a click in each of the 3 runs measured.
- The feature map `verify-install` of this repo's own skill names both template changes; its feature was driven again (`drive verify-install: ok`).
- `docs/architecture/reference-fixtures.md`, bullet "Generated verify skill: Next.js": generated again by #507, all four features verified, `dark-mode` over a `reload` with `style`; the sentences on `dark-mode` as a draft are gone.

## After merge

- To drive the committed skill yourself against the real fixture: `pnpm --dir fixtures/reference/next install --frozen-lockfile --ignore-scripts`, then `NEXT_TELEMETRY_DISABLED=1 pnpm --dir fixtures/reference/next run build`, then `node packages/cli/src/bin.ts verify drive counter --skill fixtures/verify-generated/next/verify-reference-app --root fixtures/reference/next`, the same with `dark-mode`, `health` and `todos`; each ends with `verify drive <feature>: ok`.

## Risks and deviations

- Before the first cold run, the exception in `SKILL.md` was added as #506's second review asked (read literally, the #516 bullet ruled out asserting that a state survives a reload). The ticket's Scope got the template file, `references/next.md` and the `verify-install` map with their reasons before each change; the ticket text was tightened before `start` so that the method matches #506's (template fixes in this PR, at most two cold runs) and step 1 names the fixture's build.
- Two cold runs, each by a new fresh agent with the identical brief below, each in a fresh scratch copy at the same path `/tmp/aletha-507-scratch/next` (the first copy was deleted and made again: tracked files of `fixtures/reference/next/`, `git init`, one commit, `pnpm install --frozen-lockfile --ignore-scripts`, `NEXT_TELEMETRY_DISABLED=1 pnpm run build`, `verify install` with this branch's CLI: `installed: .agents/skills/create-verification-skill (5 files)`, `diff -r` against the branch's template empty). Both agents also added a `.gitignore` with `.aletha/.cache/` to the copy; it is not part of the committed output.
- First run: `verify-reference-app` with the same four features, all verified on the first drive, every bullet asserted and no refusal case asserting a state already on screen. But it cut a promise of `dark-mode`: it removed "off survives a reload" from the map and the driver, reasoning that unchecked is what the server renders, so a snapshot after a reload shows it whether or not the setting was kept. The template forbids cutting a feature down to what can be driven; the cut came from the Next.js reference, which only said to assert such a state "after an action of the driver, or with the loop of snapshots". I measured in a separate copy (deleted afterwards): with the app as it is, the box showed unchecked and the page light after a reload and a counter click in 3 of 3 runs; with a mutant that did not store `off`, it showed checked and dark in 3 of 3 runs, also on the snapshot taken directly after the reload. So the case is drivable, and `references/next.md` now says how. The first output was not committed.
- Second run, after that fix: the `dark-mode` driver checks the box, reloads, polls snapshots until it is checked and asserts the dark background; unchecks it and asserts light; reloads again, clicks the counter and asserts `Count: 1`, then asserts the box unchecked and the light background. Its map's `Gotchas` explain the click.
- I checked the second result without editing it, every `Sub-features` bullet against its driver. `counter`: `Count: 0` on a fresh page; `Count: 1` after one click without `Count: 0`; `Count: 3` after two more without 1 or 2; `Count: 0` after a reload without `Count: 3`. `todos`: no item and no alert on a fresh page; alert and no item after an empty submit; `Enter` adds `Buy milk` as the only item, the alert (on screen before) gone and the field empty; blanks with `Enter` bring the alert back (it was gone before) with the list unchanged; `Add` appends `Walk the dog` after it, alert absent, field empty. `dark-mode`: unchecked with light background and text on a fresh page; checked with dark background and text after the click; checked and dark background after a reload (polled, then asserted); unchecked and light background after the next click; unchecked and light background after a second reload and a counter click that proves the page's code runs. `health`: `200 application/json "{\"ok\":true}"` for `GET`, `405 null ""` for `POST`. Two bullets are asserted on the background only, not also the text colour ("the page dark" after the reload, "the page light again"); I took that as asserted.
- `verify lint --require-verified` on the folder: `verify lint ok: verify-reference-app (4 feature(s), 4 verified)` (on `main`: 4 features, 3 verified). `pnpm exec eslint fixtures/verify-generated --max-warnings 0` exit 0. `diff -r` between the scratch result and the committed folder: empty.
- What the agents knew beyond the template: nothing about the app from me or from this repo; both read only the copy, the installed generator and the CLI's `--help`. By their own account they used general knowledge: React and Next.js to read `reference-app.jsx`, that exit 143 means SIGTERM, how pnpm 11 passes options to a script, Node's `fetch`; both started the app by hand while exploring under their own browser session and removed its cache folder, and used `pgrep` to check nothing was left running; the first moved `dist/` and `node_modules/` briefly to `/tmp/aletha-507-scratch/` to break `doctor` and moved them back. The spawn tool's shared context field held only "See the task.".
- The brief differs from #506's in the path, the app's directory name, the run's worktree, and the forbidden list, which names #507 (this ticket) and #516 (#506's PR) besides #506.
- Template points the agents raised that this PR does not change (the orchestrator decides): (1) both: `SKILL.md` step 2, "`<app>` is the name its users know the app by (…) without the name of the organisation or of the framework": whether "Aletha" is an organisation (both chose `reference-app`); (2) both: step 1, "Stop here if the checkout does not build or start as it is.": whether to run the build or only check it; (3) both: `references/next.md` names neither the pnpm 11 lines `Already up to date` / `Done in …` before the start nor the `[ELIFECYCLE] Command failed with exit code 143.` / `exit 143` of every stop as expected; (4) both: whether the `.gitignore` line from `references/web.md`, Evidence, goes into step 4.6's commit (and that the file may need to be created); (5) both: step 4.2, "Break one thing on purpose once (move the build away)": where to move it; (6) first: `references/next.md` names no install command for `doctor`'s fix, and does not say whether `pnpm-workspace.yaml` is a build input; (7) second: the skeleton's Evidence line with `aletha evidence run P1 "<claim>" …` is not explained by the generator, and the lint does not flag `<claim>` inside backticks; (8) second: whether drivers may import helpers from `app.mjs` or each other; (9) second: step 3's side effect "with `ctx.run` against the data directory or the app's own interface" does not name browser storage, checked through `reload`; (10) second: whether shared files (`layout.jsx`, `page.jsx`, `styles.css`) belong in every map's `covers`; (11) second: step 4.1's formatter sentence when the app's config names tooling the copy lacks; (12) second: the route example in `references/next.md` prints an empty body as nothing (both agents used `JSON.stringify`).
- Review (one round, verdict `approve`): its minor finding (the generated `SKILL.md`'s `Helpers` names `expectStyle` and `waitForSnapshot` with too few parameters and leaves out two `todos` helpers; template sentence: "`Helpers`: every helper the skill has, with how it is called") and its nits on colours (three `dark-mode` steps after a reload or a click assert the background only; the check above names two of them) and on the generated `.gitignore` sentence (true in this repo: the root `.gitignore` ignores `.aletha/.cache/`) need a template change and a third cold run, which the method rules out; they are for the orchestrator. Its nit on `next.md` ("in every run" without a count) is fixed: the sentence now says "in each of the 3 runs measured"; that wording changed after the second cold run, which read "in every run". Its nit on P3: the frozen criterion also passes when `"reload"` and `"style"` sit in different drivers; here `drivers/dark-mode.mjs` holds both (both `grep`s list it).
- I drove every feature once more without `--record`, in the scratch copy and against the fixture in the worktree (after `pnpm --dir fixtures/reference/next install --frozen-lockfile --ignore-scripts` and `NEXT_TELEMETRY_DISABLED=1 pnpm --dir fixtures/reference/next run build`; `verify doctor` there: `verify doctor ok: verify-reference-app (4 feature(s))`). All eight exit 0; the scratch and the fixture outputs differ only in timings and in the session's hash (`8874b977` in the scratch copy, `b2219c6d` here). The brief to both generating agents, verbatim (sent as the task; the context field held "See the task."):

```text
You generate a verification skill for one web app, using only an installed generator skill.

- The app is a scratch copy at `/tmp/aletha-507-scratch/next` (a git repository; its dependencies are installed). Work only there.
- The CLI the generator calls `aletha` is `node /Users/alexanderbiermann/Develop/trellis-worktrees/507/packages/cli/src/bin.ts`: wherever the text says `aletha …`, run that command line instead.
- Follow `/tmp/aletha-507-scratch/next/.agents/skills/create-verification-skill/SKILL.md` literally, from step 1 to its end, for this app. Drive every feature with `aletha verify drive <feature> --record`.
- You may read only the copy (including the installed generator under `.agents/skills/create-verification-skill/`). Do not read, in the Aletha checkout (`/Users/alexanderbiermann/Develop/trellis*`) or on GitHub: `fixtures/verify-generated/**`; `.agents/skills/verify-aletha/**`; `docs/architecture/drive.md` and `docs/architecture/reference-fixtures.md`; the issues and PRs #372, #373, #374, #495, #504, #506, #507 and #516. Do not read the CLI's source code either: only run the command line above (its `--help` output is fine).
- Change nothing outside `/tmp/aletha-507-scratch/next`.

Report, in this order:
1. The path of the skill folder you wrote and the list of its files.
2. The output of `aletha verify lint <skill folder> --require-verified`, and of each `aletha verify drive <feature> --record` run (last run per feature, complete).
3. Every place where the generator's text led you wrong or left you guessing: the sentence, quoted verbatim, with the file and step, what you did, and what it should have said.
4. Anything you knew or used beyond the generator's text and the copy.
5. How many passes it took (drives that failed before passing, and why).
```

- The complete output of the drives against the fixture (`node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/next/verify-reference-app --root fixtures/reference/next`, counter, dark-mode, health, todos, each exit 0; trailing blanks of output lines dropped):

```text
## start pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| Already up to date
| Done in 229ms using pnpm v11.25.0
| $ next start -H 127.0.0.1 -p 0
| ▲ Next.js 16.4.6
| - Local:         <url>
| - Network:       <url>
| ✓ Ready in 115ms
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-counter-b2219c6d
| opened: <url> (session verify-reference-app-counter-b2219c6d)
exit 0
## the counter starts at 0
$ aletha drive web snapshot --session verify-reference-app-counter-b2219c6d
| - generic [active] [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 0" [ref=e4]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [ref=e8]
|         - button "Add" [ref=e9]
|       - list
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## click the counter
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-b2219c6d
| ok: click role=button[name=/^Count: /]
exit 0
## the counter shows 1
$ aletha drive web snapshot --session verify-reference-app-counter-b2219c6d
| - generic [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 1" [active] [ref=e13]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [ref=e8]
|         - button "Add" [ref=e9]
|       - list
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## click the counter again
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-b2219c6d
| ok: click role=button[name=/^Count: /]
exit 0
## click the counter a third time
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-b2219c6d
| ok: click role=button[name=/^Count: /]
exit 0
## the counter shows 3
$ aletha drive web snapshot --session verify-reference-app-counter-b2219c6d
| - generic [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 3" [active] [ref=e15]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [ref=e8]
|         - button "Add" [ref=e9]
|       - list
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## reload the page
$ aletha drive web reload --session verify-reference-app-counter-b2219c6d
| ok: reload
exit 0
## the counter starts over at 0
$ aletha drive web snapshot --session verify-reference-app-counter-b2219c6d
| - generic [active] [ref=f1e1]:
|   - main [ref=f1e2]:
|     - heading "Aletha reference app" [level=1] [ref=f1e3]
|     - 'button "Count: 0" [ref=f1e4]'
|     - region "Todos" [ref=f1e5]:
|       - heading "Todos" [level=2] [ref=f1e6]
|       - generic [ref=f1e7]:
|         - text: New todo
|         - textbox "New todo" [ref=f1e8]
|         - button "Add" [ref=f1e9]
|       - list
|     - generic [ref=f1e10]:
|       - checkbox "Dark mode" [ref=f1e11]
|       - text: Dark mode
|   - alert [ref=f1e12]
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-counter-b2219c6d
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| ✓ Running next.config.mjs took 13ms
| [ELIFECYCLE] Command failed with exit code 143.
exit 143
## close the browser session
$ aletha drive web close --session verify-reference-app-counter-b2219c6d
| closed: session verify-reference-app-counter-b2219c6d
exit 0
verify drive counter: ok
## start pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| Already up to date
| Done in 215ms using pnpm v11.25.0
| $ next start -H 127.0.0.1 -p 0
| ▲ Next.js 16.4.6
| - Local:         <url>
| - Network:       <url>
| ✓ Ready in 80ms
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-dark-mode-b2219c6d
| opened: <url> (session verify-reference-app-dark-mode-b2219c6d)
exit 0
## dark mode starts off
$ aletha drive web snapshot --session verify-reference-app-dark-mode-b2219c6d
| - generic [active] [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 0" [ref=e4]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [ref=e8]
|         - button "Add" [ref=e9]
|       - list
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## the page starts light: background
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-b2219c6d
| rgb(255, 255, 255)
exit 0
## the page starts light: text
$ aletha drive web style html color --session verify-reference-app-dark-mode-b2219c6d
| rgb(26, 26, 26)
exit 0
## switch dark mode on
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode-b2219c6d
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is checked
$ aletha drive web snapshot --session verify-reference-app-dark-mode-b2219c6d
| - generic [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 0" [ref=e4]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [ref=e8]
|         - button "Add" [ref=e9]
|       - list
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [checked] [active] [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## the page is dark: background
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-b2219c6d
| rgb(26, 26, 26)
exit 0
## the page is dark: text
$ aletha drive web style html color --session verify-reference-app-dark-mode-b2219c6d
| rgb(240, 240, 240)
exit 0
## reload the page
$ aletha drive web reload --session verify-reference-app-dark-mode-b2219c6d
| ok: reload
exit 0
## wait for the stored setting (round 1)
$ aletha drive web snapshot --session verify-reference-app-dark-mode-b2219c6d
| - generic [active] [ref=f1e1]:
|   - main [ref=f1e2]:
|     - heading "Aletha reference app" [level=1] [ref=f1e3]
|     - 'button "Count: 0" [ref=f1e4]'
|     - region "Todos" [ref=f1e5]:
|       - heading "Todos" [level=2] [ref=f1e6]
|       - generic [ref=f1e7]:
|         - text: New todo
|         - textbox "New todo" [ref=f1e8]
|         - button "Add" [ref=f1e9]
|       - list
|     - generic [ref=f1e10]:
|       - checkbox "Dark mode" [checked] [ref=f1e11]
|       - text: Dark mode
|   - alert [ref=f1e12]
exit 0
## dark mode is still on after the reload
$ aletha drive web snapshot --session verify-reference-app-dark-mode-b2219c6d
| - generic [active] [ref=f1e1]:
|   - main [ref=f1e2]:
|     - heading "Aletha reference app" [level=1] [ref=f1e3]
|     - 'button "Count: 0" [ref=f1e4]'
|     - region "Todos" [ref=f1e5]:
|       - heading "Todos" [level=2] [ref=f1e6]
|       - generic [ref=f1e7]:
|         - text: New todo
|         - textbox "New todo" [ref=f1e8]
|         - button "Add" [ref=f1e9]
|       - list
|     - generic [ref=f1e10]:
|       - checkbox "Dark mode" [checked] [ref=f1e11]
|       - text: Dark mode
|   - alert [ref=f1e12]
exit 0
## the page is still dark: background
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-b2219c6d
| rgb(26, 26, 26)
exit 0
## screenshot the dark page
$ aletha drive web screenshot --name dark-mode --session verify-reference-app-dark-mode-b2219c6d
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-dark-mode-b2219c6d/dark-mode.png
exit 0
## switch dark mode off
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode-b2219c6d
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is unchecked
$ aletha drive web snapshot --session verify-reference-app-dark-mode-b2219c6d
| - generic [ref=f1e1]:
|   - main [ref=f1e2]:
|     - heading "Aletha reference app" [level=1] [ref=f1e3]
|     - 'button "Count: 0" [ref=f1e4]'
|     - region "Todos" [ref=f1e5]:
|       - heading "Todos" [level=2] [ref=f1e6]
|       - generic [ref=f1e7]:
|         - text: New todo
|         - textbox "New todo" [ref=f1e8]
|         - button "Add" [ref=f1e9]
|       - list
|     - generic [ref=f1e10]:
|       - checkbox "Dark mode" [active] [ref=f1e11]
|       - text: Dark mode
|   - alert [ref=f1e12]
exit 0
## the page is light again: background
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-b2219c6d
| rgb(255, 255, 255)
exit 0
## reload the page again
$ aletha drive web reload --session verify-reference-app-dark-mode-b2219c6d
| ok: reload
exit 0
## click the counter
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-dark-mode-b2219c6d
| ok: click role=button[name=/^Count: /]
exit 0
## the page's code is running
$ aletha drive web snapshot --session verify-reference-app-dark-mode-b2219c6d
| - generic [ref=f2e1]:
|   - main [ref=f2e2]:
|     - heading "Aletha reference app" [level=1] [ref=f2e3]
|     - 'button "Count: 1" [active] [ref=f2e13]'
|     - region "Todos" [ref=f2e5]:
|       - heading "Todos" [level=2] [ref=f2e6]
|       - generic [ref=f2e7]:
|         - text: New todo
|         - textbox "New todo" [ref=f2e8]
|         - button "Add" [ref=f2e9]
|       - list
|     - generic [ref=f2e10]:
|       - checkbox "Dark mode" [ref=f2e11]
|       - text: Dark mode
|   - alert [ref=f2e12]
exit 0
## dark mode is still off after the reload
$ aletha drive web snapshot --session verify-reference-app-dark-mode-b2219c6d
| - generic [ref=f2e1]:
|   - main [ref=f2e2]:
|     - heading "Aletha reference app" [level=1] [ref=f2e3]
|     - 'button "Count: 1" [active] [ref=f2e13]'
|     - region "Todos" [ref=f2e5]:
|       - heading "Todos" [level=2] [ref=f2e6]
|       - generic [ref=f2e7]:
|         - text: New todo
|         - textbox "New todo" [ref=f2e8]
|         - button "Add" [ref=f2e9]
|       - list
|     - generic [ref=f2e10]:
|       - checkbox "Dark mode" [ref=f2e11]
|       - text: Dark mode
|   - alert [ref=f2e12]
exit 0
## the page is still light: background
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-b2219c6d
| rgb(255, 255, 255)
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-dark-mode-b2219c6d
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| ✓ Running next.config.mjs took 8ms
| [ELIFECYCLE] Command failed with exit code 143.
exit 143
## close the browser session
$ aletha drive web close --session verify-reference-app-dark-mode-b2219c6d
| closed: session verify-reference-app-dark-mode-b2219c6d
exit 0
verify drive dark-mode: ok
## start pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| Already up to date
| Done in 272ms using pnpm v11.25.0
| $ next start -H 127.0.0.1 -p 0
| ▲ Next.js 16.4.6
| - Local:         <url>
| - Network:       <url>
| ✓ Ready in 95ms
ready
## GET /api/health answers ok
$ node --input-type=module -e "const r = await fetch(process.argv[1], { method: process.argv[2] }); console.log(r.status, r.headers.get(\"content-type\"), JSON.stringify(await r.text()));" <url>/api/health GET
| 200 application/json "{\"ok\":true}"
exit 0
## POST /api/health is not allowed
$ node --input-type=module -e "const r = await fetch(process.argv[1], { method: process.argv[2] }); console.log(r.status, r.headers.get(\"content-type\"), JSON.stringify(await r.text()));" <url>/api/health POST
| 405 null ""
exit 0
## stop pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| ✓ Running next.config.mjs took 13ms
| [ELIFECYCLE] Command failed with exit code 143.
exit 143
## close the browser session
$ aletha drive web close --session verify-reference-app-health-b2219c6d
| closed: session verify-reference-app-health-b2219c6d was not open
exit 0
verify drive health: ok
## start pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| Already up to date
| Done in 285ms using pnpm v11.25.0
| $ next start -H 127.0.0.1 -p 0
| ▲ Next.js 16.4.6
| - Local:         <url>
| - Network:       <url>
| ✓ Ready in 100ms
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-todos-b2219c6d
| opened: <url> (session verify-reference-app-todos-b2219c6d)
exit 0
## the list starts empty, without an error
$ aletha drive web snapshot --session verify-reference-app-todos-b2219c6d
| - generic [active] [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 0" [ref=e4]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [ref=e8]
|         - button "Add" [ref=e9]
|       - list
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## add with an empty field
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-b2219c6d
| ok: click role=button[name="Add"]
exit 0
## an empty todo is refused with an error
$ aletha drive web snapshot --session verify-reference-app-todos-b2219c6d
| - generic [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 0" [ref=e4]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [ref=e8]
|         - button "Add" [active] [ref=e9]
|       - alert [ref=e13]: Enter a todo first
|       - list
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## name a todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Buy milk" --session verify-reference-app-todos-b2219c6d
| ok: fill role=textbox[name="New todo"] Buy milk
exit 0
## add it with Enter
$ aletha drive web press Enter --session verify-reference-app-todos-b2219c6d
| ok: press Enter
exit 0
## the todo is listed and the error is gone
$ aletha drive web snapshot --session verify-reference-app-todos-b2219c6d
| - generic [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 0" [ref=e4]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [active] [ref=e8]
|         - button "Add" [ref=e9]
|       - list [ref=e14]:
|         - listitem [ref=e15]: Buy milk
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## type only blanks
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "   " --session verify-reference-app-todos-b2219c6d
| ok: fill role=textbox[name="New todo"]
exit 0
## add them with Enter
$ aletha drive web press Enter --session verify-reference-app-todos-b2219c6d
| ok: press Enter
exit 0
## a todo of only blanks is refused with the error
$ aletha drive web snapshot --session verify-reference-app-todos-b2219c6d
| - generic [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 0" [ref=e4]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [active] [ref=e8]
|         - button "Add" [ref=e9]
|       - alert [ref=e16]: Enter a todo first
|       - list [ref=e14]:
|         - listitem [ref=e15]: Buy milk
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## name a second todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Walk the dog" --session verify-reference-app-todos-b2219c6d
| ok: fill role=textbox[name="New todo"] Walk the dog
exit 0
## add it with the Add button
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-b2219c6d
| ok: click role=button[name="Add"]
exit 0
## both todos are listed in the order added
$ aletha drive web snapshot --session verify-reference-app-todos-b2219c6d
| - generic [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 0" [ref=e4]'
|     - region "Todos" [ref=e5]:
|       - heading "Todos" [level=2] [ref=e6]
|       - generic [ref=e7]:
|         - text: New todo
|         - textbox "New todo" [ref=e8]
|         - button "Add" [active] [ref=e9]
|       - list [ref=e14]:
|         - listitem [ref=e15]: Buy milk
|         - listitem [ref=e17]: Walk the dog
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## screenshot the list
$ aletha drive web screenshot --name todos --session verify-reference-app-todos-b2219c6d
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-todos-b2219c6d/todos.png
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-todos-b2219c6d
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
|
exit 0
## stop pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| ✓ Running next.config.mjs took 10ms
| [ELIFECYCLE] Command failed with exit code 143.
exit 143
## close the browser session
$ aletha drive web close --session verify-reference-app-todos-b2219c6d
| closed: session verify-reference-app-todos-b2219c6d
exit 0
verify drive todos: ok
```

- P6 is captured last as `pnpm gate --phase static` in the worktree, after the review record.

## Untested until merge

- The drives need the fixture's install, its build and a browser; `gate-exec` has neither the fixture install nor network, so it checks only the committed run records (P1, P5) and the text (P2, P3, P4). No Linux runner has driven this skill.
