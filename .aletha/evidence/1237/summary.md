## Summary

`aletha cockpit serve` opens the cockpit in your browser. It shows which pull requests wait for you and what their evidence says, and you can approve one or send it back there with your own GitHub account, without opening a diff. It runs only on your machine and never merges. Every page passes the automatic check for WCAG 2.1 AA and works by keyboard. New is also `aletha drive mobile`, which drives an Android app on an emulator, with a small reference app and a verify skill for it.

## Changes

- Local cockpit: listens on 127.0.0.1 only, and the printed address opens one browser session once. Requests from other sites, other ports and other names are refused; the token is on no page and in no file.
- Approving: right before sending, the server asks GitHub again for the head, the checks, the reviews, the evidence and the policy of `main`. A moved head, stale evidence, your own pull request or an App's token sends nothing.
- The queue now also stops at paths that never merge by themselves (such as migrations, sign-in and payments), even where `protectedPaths` does not name them.
- Accessibility: axe-core checks every page and dialog, light and dark, wide and narrow; it is a dev dependency only.
- `aletha drive mobile`: taps, typing, screenshots, video, colours and logs through Android's own `adb`. It refuses a real phone unless you name it with `--allow-device`.
- Reference app in plain Java without any library; the `fixtures` job builds it and refuses a build with unchecked downloads.
- The generator skill has a guide for Android apps; docs, CLI page, README and PRD status are updated.

## After merge

- [ ] Do the accessibility check that no tool can do, once: start `aletha cockpit serve`, go through the table under "Accessibility" in `docs/architecture/cockpit.md` with a screen reader (VoiceOver: Cmd+F5) and at 200 % zoom, and write the date, browser and screen reader below it, where it says "Last done: not yet".

## Risks and deviations

- Protected files changed: `fixtures.yml`, `.aletha/policy.json` with `CODEOWNERS` (the Gradle files become yours to review), `package.json` and the lockfile (axe-core), `docs/prd.md` and `docs/site/cli.html`.
- An approval in the cockpit is a real GitHub review. It cannot be tried without giving one, so the proofs use a stand-in for GitHub's API and nothing was approved on GitHub.
- The dialogs work without a script and need a recent browser (Chrome 135, Firefox 144, Safari 26.2).
- Android runs only locally: CI has no emulator, so the drives of the driver and the app ran on a Mac on 2026-12-22. CI tests the logic against a stand-in for `adb`.
- The Android skill was written by hand along the generator's text, not by an agent new to Aletha as for the other apps.
- The check of the Android build file does not read `settings.gradle` yet (#1279); that file is yours to review anyway.
- Not built: a driver for iOS and scrolling on Android.
- The app has no dependency, but the Android build plugin itself is not covered by the daily audit.
- More than the ticket named: the actions `wait`, `colour` and `press enter`, which the three journeys need, and the queue's rule above. The list of files in the ticket was extended.
- The ticket ran next to others that touch the same shared files, as you ordered on 2026-12-21.
- An approval needs a clone whose `main` is the one GitHub has; otherwise the page asks for `git fetch origin main` first.
- Between the last check and the approval a push can slip in. Only the GitHub setting "Dismiss stale pull request approvals when new commits are pushed" closes that gap.

## Untested until merge

- The build of the Android app on Linux: the job `fixtures (mobile)` shows it on this pull request.
- A review sent to the real GitHub API.
