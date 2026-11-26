I wrote the skill at `.agents/skills/verify-reference-app` and all four features passed on their first `--record` drive. `aletha verify lint … --require-verified` prints `verify lint ok … 4 verified`. I followed the generator from step 1 through step 4.6 (the commit) and did not run the step-5 hand-over. Nothing had to be removed for a broken base.

## 1. Skill folder and files

`/tmp/aletha-521-scratch/next/.agents/skills/verify-reference-app/`, committed in the copy as `dd7cf6b`, plus `verify-reference-app: list every helper`:
- `SKILL.md`
- `app.mjs`
- `drivers/counter.mjs`, `drivers/dark-mode.mjs`, `drivers/health.mjs`, `drivers/todos.mjs`
- `features/README.md` (as the skeleton wrote it)
- `features/counter.md` + `counter.run.json`
- `features/dark-mode.md` + `dark-mode.run.json`
- `features/health.md` + `health.run.json`
- `features/todos.md` + `todos.run.json`

I also created `.gitignore` (one line, `.aletha/.cache/`), as `web.md` asks, and committed it together with `.agents/skills/create-verification-skill/`.

## 2. Command outputs

**`aletha verify lint .agents/skills/verify-reference-app --require-verified`** (exit 0):
```
verify lint ok: verify-reference-app (4 feature(s), 4 verified)
```
`aletha verify list`: `counter verified`, `dark-mode verified`, `health verified`, `todos verified`. I edited the Helpers section of `SKILL.md` after the recordings; the lint above was run after that edit.

**`aletha verify drive counter --record`** (exit 0):
```
## start pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| Already up to date
| Done in 182ms using pnpm v11.25.0
| $ next start -H 127.0.0.1 -p 0
| ▲ Next.js 16.4.6
| - Local:         <url>
| - Network:       <url>
| ✓ Ready in 66ms
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-counter-3fbed354
| opened: <url> (session verify-reference-app-counter-3fbed354)
exit 0
## the counter starts at 0
$ aletha drive web snapshot --session verify-reference-app-counter-3fbed354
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
## click the counter (1)
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-3fbed354
| ok: click role=button[name=/^Count: /]
exit 0
## the counter shows 1
$ aletha drive web snapshot --session verify-reference-app-counter-3fbed354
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
## click the counter (2)
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-3fbed354
| ok: click role=button[name=/^Count: /]
exit 0
## the counter shows 2
$ aletha drive web snapshot --session verify-reference-app-counter-3fbed354
| - generic [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 2" [active] [ref=e14]'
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
## click the counter (3)
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-3fbed354
| ok: click role=button[name=/^Count: /]
exit 0
## the counter shows 3
$ aletha drive web snapshot --session verify-reference-app-counter-3fbed354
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
$ aletha drive web reload --session verify-reference-app-counter-3fbed354
| ok: reload
exit 0
## the counter started over at 0
$ aletha drive web snapshot --session verify-reference-app-counter-3fbed354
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
$ aletha drive web console error --session verify-reference-app-counter-3fbed354
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
| 
exit 0
## stop pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| ✓ Running next.config.mjs took 6ms
| [ELIFECYCLE] Command failed with exit code 143.
exit 143
## close the browser session
$ aletha drive web close --session verify-reference-app-counter-3fbed354
| closed: session verify-reference-app-counter-3fbed354
exit 0
recorded features/counter.run.json: features/counter.md is verified, last_verified 2026-11-26
verify drive counter: ok
```

**`aletha verify drive todos --record`** (exit 0):
```
## start pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| Already up to date
| Done in 165ms using pnpm v11.25.0
| $ next start -H 127.0.0.1 -p 0
| ▲ Next.js 16.4.6
| - Local:         <url>
| - Network:       <url>
| ✓ Ready in 60ms
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-todos-3fbed354
| opened: <url> (session verify-reference-app-todos-3fbed354)
exit 0
## the list starts empty, without the alert
$ aletha drive web snapshot --session verify-reference-app-todos-3fbed354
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
## add with the field empty
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-3fbed354
| ok: click role=button[name="Add"]
exit 0
## the alert is shown and nothing was added
$ aletha drive web snapshot --session verify-reference-app-todos-3fbed354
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
## type a todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Buy milk" --session verify-reference-app-todos-3fbed354
| ok: fill role=textbox[name="New todo"] Buy milk
exit 0
## add it with the button
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-3fbed354
| ok: click role=button[name="Add"]
exit 0
## the todo is listed and the alert is gone
$ aletha drive web snapshot --session verify-reference-app-todos-3fbed354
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
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## fill only blanks
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "   " --session verify-reference-app-todos-3fbed354
| ok: fill role=textbox[name="New todo"]    
exit 0
## add the blanks
$ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-3fbed354
| ok: click role=button[name="Add"]
exit 0
## the blanks are refused
$ aletha drive web snapshot --session verify-reference-app-todos-3fbed354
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
|       - alert [ref=e16]: Enter a todo first
|       - list [ref=e14]:
|         - listitem [ref=e15]: Buy milk
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## type a second todo
$ aletha drive web fill "role=textbox[name=\"New todo\"]" "Walk the dog" --session verify-reference-app-todos-3fbed354
| ok: fill role=textbox[name="New todo"] Walk the dog
exit 0
## add it with Enter
$ aletha drive web press Enter --session verify-reference-app-todos-3fbed354
| ok: press Enter
exit 0
## both todos are listed in order, the alert is gone
$ aletha drive web snapshot --session verify-reference-app-todos-3fbed354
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
|         - listitem [ref=e17]: Walk the dog
|     - generic [ref=e10]:
|       - checkbox "Dark mode" [ref=e11]
|       - text: Dark mode
|   - alert [ref=e12]
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-todos-3fbed354
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
| 
exit 0
## stop pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| ✓ Running next.config.mjs took 6ms
| [ELIFECYCLE] Command failed with exit code 143.
exit 143
## close the browser session
$ aletha drive web close --session verify-reference-app-todos-3fbed354
| closed: session verify-reference-app-todos-3fbed354
exit 0
recorded features/todos.run.json: features/todos.md is verified, last_verified 2026-11-26
verify drive todos: ok
```

**`aletha verify drive health --record`** (exit 0):
```
## start pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| Already up to date
| Done in 178ms using pnpm v11.25.0
| $ next start -H 127.0.0.1 -p 0
| ▲ Next.js 16.4.6
| - Local:         <url>
| - Network:       <url>
| ✓ Ready in 64ms
ready
## GET /api/health answers ok as JSON
$ node --input-type=module -e "const r = await fetch(process.argv[2], { method: process.argv[1] }); console.log(r.status, r.headers.get(\"content-type\"), JSON.stringify(await r.text()));" GET <url>/api/health
| 200 application/json "{\"ok\":true}"
exit 0
## POST /api/health is not allowed
$ node --input-type=module -e "const r = await fetch(process.argv[2], { method: process.argv[1] }); console.log(r.status, r.headers.get(\"content-type\"), JSON.stringify(await r.text()));" POST <url>/api/health
| 405 null ""
exit 0
## stop pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| ✓ Running next.config.mjs took 6ms
| [ELIFECYCLE] Command failed with exit code 143.
exit 143
## close the browser session
$ aletha drive web close --session verify-reference-app-health-3fbed354
| closed: session verify-reference-app-health-3fbed354 was not open
exit 0
recorded features/health.run.json: features/health.md is verified, last_verified 2026-11-26
verify drive health: ok
```

**`aletha verify drive dark-mode --record`** (exit 0):
```
## start pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| Already up to date
| Done in 160ms using pnpm v11.25.0
| $ next start -H 127.0.0.1 -p 0
| ▲ Next.js 16.4.6
| - Local:         <url>
| - Network:       <url>
| ✓ Ready in 57ms
ready
## open the app
$ aletha drive web open <url> --session verify-reference-app-dark-mode-3fbed354
| opened: <url> (session verify-reference-app-dark-mode-3fbed354)
exit 0
## the box starts unchecked
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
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
## the page is light: background-color
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-3fbed354
| rgb(255, 255, 255)
exit 0
## the page is light: color
$ aletha drive web style html color --session verify-reference-app-dark-mode-3fbed354
| rgb(26, 26, 26)
exit 0
## click the counter
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-dark-mode-3fbed354
| ok: click role=button[name=/^Count: /]
exit 0
## the counter shows 1
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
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
## check Dark mode
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode-3fbed354
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is checked
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
| - generic [ref=e1]:
|   - main [ref=e2]:
|     - heading "Aletha reference app" [level=1] [ref=e3]
|     - 'button "Count: 1" [ref=e13]'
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
## the page is dark: background-color
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-3fbed354
| rgb(26, 26, 26)
exit 0
## the page is dark: color
$ aletha drive web style html color --session verify-reference-app-dark-mode-3fbed354
| rgb(240, 240, 240)
exit 0
## screenshot the dark page
$ aletha drive web screenshot --name dark-mode-on --session verify-reference-app-dark-mode-3fbed354
| artifact: screenshot .aletha/.cache/drive/verify-reference-app-dark-mode-3fbed354/dark-mode-on.png
exit 0
## reload the page
$ aletha drive web reload --session verify-reference-app-dark-mode-3fbed354
| ok: reload
exit 0
## wait for the stored setting (1)
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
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
## after the reload the box is checked again and the counter started over
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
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
## the page is dark: background-color
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-3fbed354
| rgb(26, 26, 26)
exit 0
## the page is dark: color
$ aletha drive web style html color --session verify-reference-app-dark-mode-3fbed354
| rgb(240, 240, 240)
exit 0
## uncheck Dark mode
$ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode-3fbed354
| ok: click role=checkbox[name="Dark mode"]
exit 0
## the box is unchecked
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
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
## the page is light: background-color
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-3fbed354
| rgb(255, 255, 255)
exit 0
## the page is light: color
$ aletha drive web style html color --session verify-reference-app-dark-mode-3fbed354
| rgb(26, 26, 26)
exit 0
## click the counter before the reload
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-dark-mode-3fbed354
| ok: click role=button[name=/^Count: /]
exit 0
## the counter shows 1 before the reload
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
| - generic [ref=f1e1]:
|   - main [ref=f1e2]:
|     - heading "Aletha reference app" [level=1] [ref=f1e3]
|     - 'button "Count: 1" [active] [ref=f1e13]'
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
## reload the page again
$ aletha drive web reload --session verify-reference-app-dark-mode-3fbed354
| ok: reload
exit 0
## the counter started over
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
| - generic [active] [ref=f2e1]:
|   - main [ref=f2e2]:
|     - heading "Aletha reference app" [level=1] [ref=f2e3]
|     - 'button "Count: 0" [ref=f2e4]'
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
## click the counter after the reload
$ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-dark-mode-3fbed354
| ok: click role=button[name=/^Count: /]
exit 0
## the page's code answers the click
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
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
## the box stayed unchecked
$ aletha drive web snapshot --session verify-reference-app-dark-mode-3fbed354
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
## the page is light: background-color
$ aletha drive web style html background-color --session verify-reference-app-dark-mode-3fbed354
| rgb(255, 255, 255)
exit 0
## the page is light: color
$ aletha drive web style html color --session verify-reference-app-dark-mode-3fbed354
| rgb(26, 26, 26)
exit 0
## nothing was logged as an error
$ aletha drive web console error --session verify-reference-app-dark-mode-3fbed354
| Total messages: 1 (Errors: 0, Warnings: 0)
| Returning 0 messages for level "error"
| 
exit 0
## stop pnpm
$ pnpm run start -H 127.0.0.1 -p 0
| ✓ Running next.config.mjs took 6ms
| [ELIFECYCLE] Command failed with exit code 143.
exit 143
## close the browser session
$ aletha drive web close --session verify-reference-app-dark-mode-3fbed354
| closed: session verify-reference-app-dark-mode-3fbed354
exit 0
recorded features/dark-mode.run.json: features/dark-mode.md is verified, last_verified 2026-11-26
verify drive dark-mode: ok
```

Step-4 checks:
- **Doctor:** `verify doctor ok` at first. With `dist` renamed it reported `✖ doctor: the app is not built (dist/BUILD_ID is missing); run NEXT_TELEMETRY_DISABLED=1 pnpm run build`, and `ok` again after renaming it back.
- **Leftover processes:** after the recorded drives, `pgrep -fl "$(pwd -P)"` listed nothing, and no stop block contains `cannot stop`.
- **Killed runs:** `verify cleanup --dry-run` printed `would stop 0 process group(s), would remove 0 temp dir(s)`.
- **Evidence:** it is still in `.aletha/.cache/drive/<session>/`, including `dark-mode-on.png`. `git check-ignore -v` names `.gitignore:1:.aletha/.cache/`.

## 3. Where the generator's text led me wrong or left me guessing

1. **SKILL.md step 3:** "once the lint is clean (step 2), give the first feature a driver that only opens the page (or attaches) and takes a snapshot". Step 2 alone cannot get a clean lint: the skeleton's lint reports `features/: no feature map; add features/<id>.md and its driver drivers/<id>.mjs`, and `doctor`/`drive` refuse until that finding is gone.
   - What I did: I wrote the `counter` map and a driver that only opens and takes a snapshot, as part of getting the lint clean, then ran the probe drive.
   - It should say: "the lint is clean except for features; write the first map and a snapshot-only driver now, then lint".

2. **SKILL.md step 2, `Evidence`:** "Keep that command where the repository has `.aletha/policy.json`". The skeleton prints `aletha evidence run …` as fixed text, not as a placeholder, and the copy has no policy. "Keep" only implies removing it elsewhere.
   - What I did: I replaced it with a sentence saying there is no policy, so the proof is the transcript and the run record.
   - It should say: "where the repository has no `.aletha/policy.json`, replace the skeleton's `aletha evidence run` line with …".

3. **SKILL.md step 2, `doctor`:** "the package manager's own settings belong to the check of the install". It does not say what the install check compares.
   - The problem: `pnpm install --frozen-lockfile` printed `Already up to date` and left `node_modules/.modules.yaml` untouched (mtime 20:50:21, older than the edit time of any later lockfile touch). An mtime check of lockfile against `node_modules` would therefore keep failing after the fix it names.
   - What I did: the install check is only that `node_modules/next/package.json` exists. `pnpm-workspace.yaml` is in neither check.
   - It should say what the install check compares, if anything, beyond the dependencies being present.

4. **SKILL.md step 1:** "Run the install and the build the interview found once". The repository names no install command; only `smoke.mjs`'s error text names `pnpm --dir fixtures/reference/<name> install --frozen-lockfile --ignore-scripts`.
   - What I did: I used `next.md`'s `pnpm install --frozen-lockfile` and named the same command in `doctor`, without `--ignore-scripts`.

5. **web.md `style`:** "Run the call by hand in both states and assert what it printed." This conflicts with SKILL.md step 3: "explore the app through the runner, never by starting it yourself".
   - What I did: I read the values through a probe driver run without `--record`.
   - It should say: "in a probe driver run without `--record`".

6. **web.md "What goes into the generated skill":** "`Doctor`: that the first `open` reports a missing Playwright or browser with the command that installs it", and the `Cleanup` bullet that a killed run leaves its browser session open. Both conflict with SKILL.md step 2: "write nothing you did not observe".
   - What I did: I wrote both from the reference without observing them. I never removed the browser and never killed a run.

7. **SKILL.md step 2, `Helpers`:** "every helper the skill has, with its exact parameters … Helpers are functions in `app.mjs` or in a driver." It is unclear whether local closures inside `drive()` (`items`, `field`, `expectItems`, `colours`, `request`) count.
   - What I did: I first listed only `web` and `newest`, then added the closures after the recordings. `SKILL.md` is not part of a run record, so no re-recording was needed.

8. **SKILL.md step 4.6:** "Commit the skill folder …". The scratch repository has no git identity, and the generator says nothing about `dist/` and `node_modules/` being untracked and not ignored here. Its `next.config.mjs` comment says the repository's root `.gitignore` covers `dist/`, but this copy has no root.
   - What I did: I committed with `git -c user.name=scratch -c user.email=scratch@example.invalid` and added only `.aletha/.cache/` to `.gitignore`. `dist/` and `node_modules/` are still untracked.

9. **Route-handler map:** the format's `How to get to it (user POV)` doesn't fit a handler whose users are programs. `next.md` says "its users are programs" but gives no wording for that section. I described the caller (a monitor or load balancer).

10. **SKILL.md step 3, "Before you leave a promise out because its check could never fail, break the promise once".** I left out two behaviours for other reasons:
    - the trimming of a todo, because a snapshot cannot show it (`web.md`);
    - the todo list resetting on reload, because nothing promises it.

    So I did not break-test either. I also did not break-test the "unchecked survives reload" check, which the text says it measured for Next.js.

## 4. What I knew or used beyond the generator and the copy

- `node -e` puts the first extra argument at `process.argv[1]` (no script path). I relied on that so one `REQUEST` string serves both the GET and the POST of `health`.
- The way I built the `health` driver's `node -e` string (method at `argv[1]`, URL at `argv[2]`) and the regex parsing of the snapshot's `out` in `todos` are general JS/Node knowledge.
- `git -c user.name/... commit` to commit without a configured identity.
- `--help` output of `aletha verify`, `verify new`, `verify drive`, `verify lint`, `verify cleanup`, `drive web`, `drive web screenshot` and `evidence run`. I used it for `--name` on screenshots and for `--require-verified`.
- I briefly wrote the recorded transcripts to `/tmp/aletha-521-drive-logs/`, which is outside the copy, and deleted it afterwards.
- I touched `app/styles.css` to test `doctor`'s outdated-build check: it reported `the build is older than app`. I rebuilt afterwards; its content is unchanged.

## 5. Passes

Every drive passed on its first run.
- I ran two probe drives without `--record`: `counter` with only open and snapshot, and `dark-mode` to read the computed colours.
- Then I ran one unrecorded drive each of the full `counter`, `todos`, `dark-mode` and `health` drivers, all ok.
- Then one `--record` run per feature, all ok.

No drive failed. The only failures were the two deliberate `doctor` breaks (renamed `dist`, touched source).
