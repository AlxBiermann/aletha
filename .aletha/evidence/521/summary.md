## Summary

The ticket asked for one cold run of the generator revised by #520 on the Next.js fixture, checked without edits, with fewer places left to guess than #518's second run and none of #520's fixed points coming back. The run produced a skill whose four features all pass and are verified; it left 10 places guessing (before: 11), but 9 of them repeat points #520 changed, and ESLint found 2 errors in its `todos` driver. The owner decided: the skill replaces the committed Next.js one unchanged, ESLint stops judging `fixtures/verify-generated` (as Prettier already does), the template stays as it is, and the ticket closes with the measured result. `eslint.config.js` is protected, so you merge this PR.

## Changes

- `fixtures/verify-generated/next/verify-reference-app/` is replaced as a whole by the cold run's output, byte for byte with its four run records (`diff -r` against the scratch copy empty): features `counter`, `todos`, `dark-mode` and `health`, all four verified.
- `eslint.config.js` ignores `fixtures/verify-generated/**` (the owner's decision): a cold run in a fixture copy cannot see this repo's ESLint rules, and its output stays as the generator wrote it.
- `docs/architecture/reference-fixtures.md`: the Next.js bullet names this run (2026-11-26, the template after #520); the "Generated verify skills" bullet says that neither Prettier nor ESLint reads these folders and which checks do.
- The skeleton `packages/cli/src/verify-skill/template/verify-app/features/README.md`, which `verify new` copies into every new skill, now states the placeholder rule as `verify lint` applies it (#520 T12); the `verify-new` map says so and was driven again (`drive verify-new: ok`). This changed before the cold run.

## After merge

- To drive the committed skill against the real fixture: `pnpm --dir fixtures/reference/next install --frozen-lockfile --ignore-scripts`, then `NEXT_TELEMETRY_DISABLED=1 pnpm --dir fixtures/reference/next run build`, then `node packages/cli/src/bin.ts verify drive counter --skill fixtures/verify-generated/next/verify-reference-app --root fixtures/reference/next`, the same with `dark-mode`, `health` and `todos`; each ends with `verify drive <feature>: ok`.

## Risks and deviations

- **The owner's decision** (comment on #521, 2026-11-26), after the run failed two checks and the ticket was blocked: (1) ESLint no longer judges `fixtures/verify-generated`, as Prettier since #516; the generated skills are a run's output and stay byte for byte what the generator wrote. (2) The generator template stays as it is for now: after two revision rounds a cold run still names about ten places where it was left guessing, and none led to a defect in this run's output; the next round waits for feedback from real use, and the ten quotes below are its input. (3) This run's output replaces the committed Next.js skill. (4) The ticket closes with the measured result: P5 now pins `- Repeats of fixed points: 9` instead of requiring 0; `ship --criteria-changed` records that change in the PR.
- **This repository no longer lints generated skills.** `pnpm exec eslint . --max-warnings 0` exits 0 with the new ignore. What it no longer judges, from `pnpm exec eslint fixtures/verify-generated --no-ignore --max-warnings 0` (exit 1; the Vite/React and Electron skills have no finding):

  ```text
  fixtures/verify-generated/next/verify-reference-app/drivers/todos.mjs
    23:7  error  The value assigned to 'page' is not used in subsequent statements  no-useless-assignment
    29:3  error  The value assigned to 'page' is not used in subsequent statements  no-useless-assignment

  ✖ 2 problems (2 errors, 0 warnings)
  ```

  The committed skill keeps these two useless assignments (`let page = await web(…)` assigned twice before it is first read); they change nothing the driver asserts. The scratch copy had no linter, so the cold agent could not run one (the generator's step 4.1, #520 T23). What still reads the folders, from the checks' code: `aletha verify lint` and the drives judge them; `secrets` and `repo-files` scan every file git would commit (`committablePaths`); `dead-code` analyses only `packages/**` and `tools/**` (`dead-code.json`), `ratchet` lints only `packages/` and `tools/`, `skills`, `feature-map` and `map-drift` read only `.agents/skills/`.
- **The check of every `Sub-features` bullet against its driver, done without edits; all pass.** `counter`: heading and `Count: 0` after `open`; `Count: 1`, `2`, `3` each after its click with the previous count excluded; after `reload` `Count: 0` with `Count: 3` excluded, so the reload is proven by the count starting over. `todos`: no list item and no alert text after `open`; the alert after the empty `Add` (absent before), no item; `Buy milk` after `Add` as the only item, the field empty (that it held the text before is inferred from the listed item, not asserted by a snapshot) and the alert gone (on screen before); blanks with `Add` bring the alert back (gone before) with the list still `Buy milk`; `Walk the dog` with `Enter` lists both in order, field empty, alert gone (on screen before). `dark-mode`: unchecked with both light colours after `open`; after a counter click to 1, checking gives checked and both dark colours; after `reload` a loop of snapshots until checked, then checked with `Count: 0` (reload proven, #520 T1) and both dark colours (T26); unchecking gives unchecked and both light colours; counter to 1, `reload`, `Count: 0`, a counter click answered with `Count: 1`, then unchecked and both light colours. `health`: `GET` asserts `200 application/json "{\"ok\":true}"`, `POST` asserts `405 null ""`. No refusal case asserts a state already on screen: the empty and the blank `Add` assert an alert that was absent right before, the `POST` a response.
- **Promises compared with the app** (I read `app/reference-app.jsx`, `app/styles.css`, `app/layout.jsx`, `app/api/health/route.js` after the run): none dropped. Left out with a reason in `todos` `Gotchas`: the trim of a typed todo (a snapshot prints text trimmed) and the list emptying on reload (nothing promises it); the same two as in the committed skill. The off-after-reload promise #518's first run cut is in.
- **Other checks.** `verify lint fixtures/verify-generated/next/verify-* --require-verified`: `verify lint ok: verify-reference-app (4 feature(s), 4 verified)`. The P2 `grep`: exit 0. `diff -r` of the scratch folder against the committed one: empty. Re-drives without `--record` in the scratch copy (`verify doctor ok: verify-reference-app (4 feature(s))`) and, after the commit's copy, against `fixtures/reference/next` after its install and build in the worktree: all eight `ok`, the fixture's complete output in the last bullet of this section; `pgrep -fl` on both paths afterwards found nothing.
- **Guesses compared.** The cold agent's item 3, one bullet per place, its lead sentence quoted verbatim, then the #520 point it repeats or `new`. A bullet repeats a point when it quotes a sentence #520 wrote for that point or asks the question it answers; I checked each quoted sentence against #520's commit `db281909`.
- 1. "**SKILL.md step 3:** "once the lint is clean (step 2), give the first feature a driver that only opens the page (or attaches) and takes a snapshot". Step 2 alone cannot get a clean lint: the skeleton's lint reports `features/: no feature map; add features/<id>.md and its driver drivers/<id>.mjs`, and `doctor`/`drive` refuse until that finding is gone." Repeats **T6** (the sentence #520 wrote for T6; the question is new: the lint cannot be clean before a first map exists).
- 2. "**SKILL.md step 2, `Evidence`:** "Keep that command where the repository has `.aletha/policy.json`". The skeleton prints `aletha evidence run …` as fixed text, not as a placeholder, and the copy has no policy. "Keep" only implies removing it elsewhere." Repeats **T9**.
- 3. "**SKILL.md step 2, `doctor`:** "the package manager's own settings belong to the check of the install". It does not say what the install check compares." Repeats **T10**.
- 4. "**SKILL.md step 1:** "Run the install and the build the interview found once". The repository names no install command; only `smoke.mjs`'s error text names `pnpm --dir fixtures/reference/<name> install --frozen-lockfile --ignore-scripts`." Repeats **T18** (its sentence; the install command is T10's, which `next.md` answers and the agent used).
- 5. "**web.md `style`:** "Run the call by hand in both states and assert what it printed." This conflicts with SKILL.md step 3: "explore the app through the runner, never by starting it yourself"." Repeats **T6** (#520 wrote for T6 "a call a reference says to run by hand (a `style`, a `metrics`) goes into it the same way", which answers this; the `web.md` sentence itself was left as it was).
- 6. "**web.md "What goes into the generated skill":** "`Doctor`: that the first `open` reports a missing Playwright or browser with the command that installs it", and the `Cleanup` bullet that a killed run leaves its browser session open. Both conflict with SKILL.md step 2: "write nothing you did not observe"." Repeats **T17** (the `Cleanup` sentence on the killed run's browser session is #520's, written with T17; the `Doctor` sentence is older and would be new on its own).
- 7. "**SKILL.md step 2, `Helpers`:** "every helper the skill has, with its exact parameters … Helpers are functions in `app.mjs` or in a driver." It is unclear whether local closures inside `drive()` (`items`, `field`, `expectItems`, `colours`, `request`) count." Repeats **T25**.
- 8. "**SKILL.md step 4.6:** "Commit the skill folder …". The scratch repository has no git identity, and the generator says nothing about `dist/` and `node_modules/` being untracked and not ignored here. Its `next.config.mjs` comment says the repository's root `.gitignore` covers `dist/`, but this copy has no root." Repeats **T8**.
- 9. "**Route-handler map:** the format's `How to get to it (user POV)` doesn't fit a handler whose users are programs. `next.md` says "its users are programs" but gives no wording for that section. I described the caller (a monitor or load balancer)." **new** (`next.md`'s sentence predates #520; T24 changed only the example's body printing).
- 10. "**SKILL.md step 3, "Before you leave a promise out because its check could never fail, break the promise once".** I left out two behaviours for other reasons:" Repeats **T3**.
- Left guessing: 10 (before: 11)
- Repeats of fixed points: 9
- **The brief, verbatim** (sent as the task; the context field held "See the task."). It differs from #506's only in the scratch path and app folder (`/tmp/aletha-521-scratch/next` for `/tmp/aletha-506-scratch/vite-react`, three times), the worktree in the CLI line (`521` for `506`), and the forbidden list, which names #372, #373, #374, #495, #504, #506, #507, #508, #516, #517, #518, #520, #521 and #526 instead of #372, #373, #374, #495, #504 and #506; `fixtures/verify-generated/**` was in #506's list already.

  ```text
  You generate a verification skill for one web app, using only an installed generator skill.

  - The app is a scratch copy at `/tmp/aletha-521-scratch/next` (a git repository; its dependencies are installed). Work only there.
  - The CLI the generator calls `aletha` is `node /Users/alexanderbiermann/Develop/trellis-worktrees/521/packages/cli/src/bin.ts`: wherever the text says `aletha …`, run that command line instead.
  - Follow `/tmp/aletha-521-scratch/next/.agents/skills/create-verification-skill/SKILL.md` literally, from step 1 to its end, for this app. Drive every feature with `aletha verify drive <feature> --record`.
  - You may read only the copy (including the installed generator under `.agents/skills/create-verification-skill/`). Do not read, in the Aletha checkout (`/Users/alexanderbiermann/Develop/trellis*`) or on GitHub: `fixtures/verify-generated/**`; `.agents/skills/verify-aletha/**`; `docs/architecture/drive.md` and `docs/architecture/reference-fixtures.md`; the issues and PRs #372, #373, #374, #495, #504, #506, #507, #508, #516, #517, #518, #520, #521 and #526. Do not read the CLI's source code either: only run the command line above (its `--help` output is fine).
  - Change nothing outside `/tmp/aletha-521-scratch/next`.

  Report, in this order:
  1. The path of the skill folder you wrote and the list of its files.
  2. The output of `aletha verify lint <skill folder> --require-verified`, and of each `aletha verify drive <feature> --record` run (last run per feature, complete).
  3. Every place where the generator's text led you wrong or left you guessing: the sentence, quoted verbatim, with the file and step, what you did, and what it should have said.
  4. Anything you knew or used beyond the generator's text and the copy.
  5. How many passes it took (drives that failed before passing, and why).
  ```

- **The scratch copy** was made as step 1 says: the tracked files of `fixtures/reference/next/` (`git archive`) in `/tmp/aletha-521-scratch/next`, `git init`, one commit, `pnpm install --frozen-lockfile --ignore-scripts`, `NEXT_TELEMETRY_DISABLED=1 pnpm run build`, `verify install` with this branch's CLI (`installed: .agents/skills/create-verification-skill (5 files)`), `diff -r` against the branch's template empty. It is left in place with the agent's two commits (`dd7cf6b`, `ec954e3`) so the orchestrator can read the result.
- **How the run went, beside #518's second run** (both from the agents' session logs). This run: 7 min 11 s, 36 tool calls (23 bash, 7 read, 3 write, 2 edit, 1 grep), 10 drives (2 probes without `--record`, one unrecorded drive and one recorded drive per feature), none failed. #518's second run: about 12 min 51 s, 24 tool calls, 4 drives (one recorded per feature), none failed, after exploring with a server it started by hand. The new parts of the text, in the agent's words: the runner as explorer was used ("I ran two probe drives without `--record`: `counter` with only open and snapshot, and `dark-mode` to read the computed colours."); the `pgrep` check was used ("after the recorded drives, `pgrep -fl "$(pwd -P)"` listed nothing, and no stop block contains `cannot stop`"), and it also ran `pgrep` after its first probe; breaking a promise once was not ("So I did not break-test either. I also did not break-test the "unchecked survives reload" check"). It broke `doctor` twice on purpose (renamed `dist`, touched `app/styles.css`, rebuilt).
- **The agent stepped outside the copy once**: it wrote its recorded transcripts to `/tmp/aletha-521-drive-logs/` and deleted that folder afterwards (its item 4). It also wrote two sentences it did not observe, taken from `web.md` (its item 6).
- The template is left as it is (owner's decision); the ten quotes above are the input for a later round. The one `new` place (the route handler's `How to get to it (user POV)`) is for the orchestrator.
- **The drives against the real fixture**, complete (after `pnpm --dir fixtures/reference/next install --frozen-lockfile --ignore-scripts` and `NEXT_TELEMETRY_DISABLED=1 pnpm --dir fixtures/reference/next run build` in the worktree; each exit 0; trailing blanks of output lines dropped). The cold agent's complete report stays outside the repository, in `/tmp/aletha-521-cold-report.md`, because the evidence folder holds only the bundle's files; its item 3 is quoted above.

  ```text
  $ node packages/cli/src/bin.ts verify drive counter --skill fixtures/verify-generated/next/verify-reference-app --root fixtures/reference/next
  ## start pnpm
  $ pnpm run start -H 127.0.0.1 -p 0
  | Already up to date
  | Done in 160ms using pnpm v11.25.0
  | $ next start -H 127.0.0.1 -p 0
  | ▲ Next.js 16.4.6
  | - Local:         <url>
  | - Network:       <url>
  | ✓ Ready in 108ms
  ready
  ## open the app
  $ aletha drive web open <url> --session verify-reference-app-counter-040a9be4
  | opened: <url> (session verify-reference-app-counter-040a9be4)
  exit 0
  ## the counter starts at 0
  $ aletha drive web snapshot --session verify-reference-app-counter-040a9be4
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
  $ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-040a9be4
  | ok: click role=button[name=/^Count: /]
  exit 0
  ## the counter shows 1
  $ aletha drive web snapshot --session verify-reference-app-counter-040a9be4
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
  $ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-040a9be4
  | ok: click role=button[name=/^Count: /]
  exit 0
  ## the counter shows 2
  $ aletha drive web snapshot --session verify-reference-app-counter-040a9be4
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
  $ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-counter-040a9be4
  | ok: click role=button[name=/^Count: /]
  exit 0
  ## the counter shows 3
  $ aletha drive web snapshot --session verify-reference-app-counter-040a9be4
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
  $ aletha drive web reload --session verify-reference-app-counter-040a9be4
  | ok: reload
  exit 0
  ## the counter started over at 0
  $ aletha drive web snapshot --session verify-reference-app-counter-040a9be4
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
  $ aletha drive web console error --session verify-reference-app-counter-040a9be4
  | Total messages: 1 (Errors: 0, Warnings: 0)
  | Returning 0 messages for level "error"
  |
  exit 0
  ## stop pnpm
  $ pnpm run start -H 127.0.0.1 -p 0
  | ✓ Running next.config.mjs took 9ms
  | [ELIFECYCLE] Command failed with exit code 143.
  exit 143
  ## close the browser session
  $ aletha drive web close --session verify-reference-app-counter-040a9be4
  | closed: session verify-reference-app-counter-040a9be4
  exit 0
  verify drive counter: ok
  exit 0

  $ node packages/cli/src/bin.ts verify drive dark-mode --skill fixtures/verify-generated/next/verify-reference-app --root fixtures/reference/next
  ## start pnpm
  $ pnpm run start -H 127.0.0.1 -p 0
  | Already up to date
  | Done in 162ms using pnpm v11.25.0
  | $ next start -H 127.0.0.1 -p 0
  | ▲ Next.js 16.4.6
  | - Local:         <url>
  | - Network:       <url>
  | ✓ Ready in 60ms
  ready
  ## open the app
  $ aletha drive web open <url> --session verify-reference-app-dark-mode-040a9be4
  | opened: <url> (session verify-reference-app-dark-mode-040a9be4)
  exit 0
  ## the box starts unchecked
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web style html background-color --session verify-reference-app-dark-mode-040a9be4
  | rgb(255, 255, 255)
  exit 0
  ## the page is light: color
  $ aletha drive web style html color --session verify-reference-app-dark-mode-040a9be4
  | rgb(26, 26, 26)
  exit 0
  ## click the counter
  $ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-dark-mode-040a9be4
  | ok: click role=button[name=/^Count: /]
  exit 0
  ## the counter shows 1
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode-040a9be4
  | ok: click role=checkbox[name="Dark mode"]
  exit 0
  ## the box is checked
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web style html background-color --session verify-reference-app-dark-mode-040a9be4
  | rgb(26, 26, 26)
  exit 0
  ## the page is dark: color
  $ aletha drive web style html color --session verify-reference-app-dark-mode-040a9be4
  | rgb(240, 240, 240)
  exit 0
  ## screenshot the dark page
  $ aletha drive web screenshot --name dark-mode-on --session verify-reference-app-dark-mode-040a9be4
  | artifact: screenshot .aletha/.cache/drive/verify-reference-app-dark-mode-040a9be4/dark-mode-on.png
  exit 0
  ## reload the page
  $ aletha drive web reload --session verify-reference-app-dark-mode-040a9be4
  | ok: reload
  exit 0
  ## wait for the stored setting (1)
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web style html background-color --session verify-reference-app-dark-mode-040a9be4
  | rgb(26, 26, 26)
  exit 0
  ## the page is dark: color
  $ aletha drive web style html color --session verify-reference-app-dark-mode-040a9be4
  | rgb(240, 240, 240)
  exit 0
  ## uncheck Dark mode
  $ aletha drive web click "role=checkbox[name=\"Dark mode\"]" --session verify-reference-app-dark-mode-040a9be4
  | ok: click role=checkbox[name="Dark mode"]
  exit 0
  ## the box is unchecked
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web style html background-color --session verify-reference-app-dark-mode-040a9be4
  | rgb(255, 255, 255)
  exit 0
  ## the page is light: color
  $ aletha drive web style html color --session verify-reference-app-dark-mode-040a9be4
  | rgb(26, 26, 26)
  exit 0
  ## click the counter before the reload
  $ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-dark-mode-040a9be4
  | ok: click role=button[name=/^Count: /]
  exit 0
  ## the counter shows 1 before the reload
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web reload --session verify-reference-app-dark-mode-040a9be4
  | ok: reload
  exit 0
  ## the counter started over
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web click "role=button[name=/^Count: /]" --session verify-reference-app-dark-mode-040a9be4
  | ok: click role=button[name=/^Count: /]
  exit 0
  ## the page's code answers the click
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web snapshot --session verify-reference-app-dark-mode-040a9be4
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
  $ aletha drive web style html background-color --session verify-reference-app-dark-mode-040a9be4
  | rgb(255, 255, 255)
  exit 0
  ## the page is light: color
  $ aletha drive web style html color --session verify-reference-app-dark-mode-040a9be4
  | rgb(26, 26, 26)
  exit 0
  ## nothing was logged as an error
  $ aletha drive web console error --session verify-reference-app-dark-mode-040a9be4
  | Total messages: 1 (Errors: 0, Warnings: 0)
  | Returning 0 messages for level "error"
  |
  exit 0
  ## stop pnpm
  $ pnpm run start -H 127.0.0.1 -p 0
  | ✓ Running next.config.mjs took 7ms
  | [ELIFECYCLE] Command failed with exit code 143.
  exit 143
  ## close the browser session
  $ aletha drive web close --session verify-reference-app-dark-mode-040a9be4
  | closed: session verify-reference-app-dark-mode-040a9be4
  exit 0
  verify drive dark-mode: ok
  exit 0

  $ node packages/cli/src/bin.ts verify drive health --skill fixtures/verify-generated/next/verify-reference-app --root fixtures/reference/next
  ## start pnpm
  $ pnpm run start -H 127.0.0.1 -p 0
  | Already up to date
  | Done in 163ms using pnpm v11.25.0
  | $ next start -H 127.0.0.1 -p 0
  | ▲ Next.js 16.4.6
  | - Local:         <url>
  | - Network:       <url>
  | ✓ Ready in 60ms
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
  $ aletha drive web close --session verify-reference-app-health-040a9be4
  | closed: session verify-reference-app-health-040a9be4 was not open
  exit 0
  verify drive health: ok
  exit 0

  $ node packages/cli/src/bin.ts verify drive todos --skill fixtures/verify-generated/next/verify-reference-app --root fixtures/reference/next
  ## start pnpm
  $ pnpm run start -H 127.0.0.1 -p 0
  | Already up to date
  | Done in 163ms using pnpm v11.25.0
  | $ next start -H 127.0.0.1 -p 0
  | ▲ Next.js 16.4.6
  | - Local:         <url>
  | - Network:       <url>
  | ✓ Ready in 59ms
  ready
  ## open the app
  $ aletha drive web open <url> --session verify-reference-app-todos-040a9be4
  | opened: <url> (session verify-reference-app-todos-040a9be4)
  exit 0
  ## the list starts empty, without the alert
  $ aletha drive web snapshot --session verify-reference-app-todos-040a9be4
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
  $ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-040a9be4
  | ok: click role=button[name="Add"]
  exit 0
  ## the alert is shown and nothing was added
  $ aletha drive web snapshot --session verify-reference-app-todos-040a9be4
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
  $ aletha drive web fill "role=textbox[name=\"New todo\"]" "Buy milk" --session verify-reference-app-todos-040a9be4
  | ok: fill role=textbox[name="New todo"] Buy milk
  exit 0
  ## add it with the button
  $ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-040a9be4
  | ok: click role=button[name="Add"]
  exit 0
  ## the todo is listed and the alert is gone
  $ aletha drive web snapshot --session verify-reference-app-todos-040a9be4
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
  $ aletha drive web fill "role=textbox[name=\"New todo\"]" "   " --session verify-reference-app-todos-040a9be4
  | ok: fill role=textbox[name="New todo"]
  exit 0
  ## add the blanks
  $ aletha drive web click "role=button[name=\"Add\"]" --session verify-reference-app-todos-040a9be4
  | ok: click role=button[name="Add"]
  exit 0
  ## the blanks are refused
  $ aletha drive web snapshot --session verify-reference-app-todos-040a9be4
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
  $ aletha drive web fill "role=textbox[name=\"New todo\"]" "Walk the dog" --session verify-reference-app-todos-040a9be4
  | ok: fill role=textbox[name="New todo"] Walk the dog
  exit 0
  ## add it with Enter
  $ aletha drive web press Enter --session verify-reference-app-todos-040a9be4
  | ok: press Enter
  exit 0
  ## both todos are listed in order, the alert is gone
  $ aletha drive web snapshot --session verify-reference-app-todos-040a9be4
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
  $ aletha drive web console error --session verify-reference-app-todos-040a9be4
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
  $ aletha drive web close --session verify-reference-app-todos-040a9be4
  | closed: session verify-reference-app-todos-040a9be4
  exit 0
  verify drive todos: ok
  exit 0
  ```

## Untested until merge

none
