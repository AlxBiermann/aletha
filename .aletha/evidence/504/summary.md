## Summary

The generator skill that `aletha verify install` ships did not know `aletha drive web perf start|stop` and `aletha drive web metrics`, which exist since #460, and its Electron reference did not say whether `reload`, `style`, `perf` and `metrics` work on an attached app. Both references now say so, every sentence from my own runs of the CLI on 2026-11-26. A generated verify skill can now give a feature a node or listener budget and attach a performance trace, and an Electron skill can drive a reload and a colour instead of keeping such a feature as a draft. Only Markdown in the template and one feature map change.

## Changes

- `references/web.md`, Actions: three new rows (`perf start`, `perf stop`, `metrics`), a paragraph on `metrics` (garbage collection first, the eight counter lines in their order, how `--max Nodes=…` fails the call and the drive, that `JSHeapTotalSize` takes no budget, that the driver's own first action with a target adds 13 listeners, that the heap moves while the counts do not), when a driver uses a budget (one the feature map states, never a duration), a paragraph on `perf` (where the file lands, its size, the refused second `perf start`, that a driver reads nothing out of the trace) and a driver example with both.
- `references/web.md`, Evidence: `perf start --name` and `perf stop` as a recording next to video and trace, and that an unfinished perf trace is discarded with the session.
- `references/electron.md`, "The driver attaches": `reload`, `style`, `perf` and `metrics` named among the actions run on an attached app, each with what it printed there: a reload keeps the window and the processes and starts the page's memory over while `localStorage` stays; `style` reads the colour from `html`, as on the web; perf trace sizes; the counters after attach, after reloads and after the driver's first click.
- `.agents/skills/verify-aletha/features/verify-install.md`: the sentence on what the references name; the feature was driven again.

## After merge

none

## Risks and deviations

- Measurements, 2026-11-26, macOS 27.2.1, Node 24.14.1, `playwright@1.65.1`, CLI from sources on main at 7a7bd14. Web: the Vite/React reference fixture (`vite@8.3.8`, `react@19.3.1`), built and served with `vite preview`, driven with `node packages/cli/src/bin.ts drive web open|metrics|perf start|perf stop|click|fill|press|snapshot|screenshot|console|reload|style|trace|video|close`. Electron: the Electron reference fixture (`electron@45.4.1`, Chrome 156 inside), installed with `pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts` and `pnpm --dir fixtures/reference/electron exec install-electron`, started as the reference says (`pnpm run start --remote-debugging-port=0 --user-data-dir=` a temp folder, plus the fixture's `--hidden`), then `drive web attach`, the same actions, and `pgrep` and `/json/version` around the reloads.
- Measured values in the text: web `metrics` after open Documents 1, Frames 1, JSEventListeners 161, LayoutObjects 26, Nodes 43, Resources 0; 174 and 44 after the first click, fill or style, back after a reload; JSHeapUsedSize 2048016 to 2075452 in one state. Perf traces 130 to 150 KB without action, 520 to 600 KB around one click, 1.25 MB around three. Electron: Nodes 58 and JSEventListeners 16 after attach and after each of five reloads, 60 and 29 after a click, 42 listeners after a second attach without reload; perf 626 KB around one click, 148 KB without action; `style html background-color` white, then `rgb(26, 26, 26)` with dark mode on, `style body background-color` transparent in both states.
- All four actions work on an attached Electron app, so #508 needs no draft for any of them.
- After writing, I followed the new paragraphs once in a scratch copy of the web fixture outside the repository: installed the generator, `verify new`, a `counter` feature whose driver records a perf trace around three clicks and asserts `metrics --max Nodes=50 --max JSEventListeners=180` (budget measured by hand: 44 and 174). `verify lint`, `verify doctor` and `verify drive counter --record` passed; with `Nodes=40` the drive failed at the metrics call with `Nodes is 44 (max 40)`. What left me guessing went into the text: how large a margin, that `perf start` needs an open session, that an over-budget call fails the drive, and a driver example. This was not a cold read: I wrote the text I followed.
- Once, on the attached Electron app after a perf trace, `Resources` read 0 where it otherwise read 2; I could not reproduce it, so the text does not mention it. A budget is a maximum, so a lower reading never fails a driver.
- The template's `SKILL.md` needs no change for #506, #507 and #508: it sends a web or Electron surface to these references.
- The CLI's help says the perf trace loads in Chrome DevTools' Performance panel; I did not open one there.

## Untested until merge

- The proofs are greps and the `verify-install` drive; they need no browser and should pass on the Linux runner as they do here. The measurements were made on macOS only; nothing in the text was run on Linux or Windows.
