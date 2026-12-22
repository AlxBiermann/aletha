---
name: verify-reference-app
description: Drives the Aletha reference app for Android on a running emulator the way a user does (taps, typed text, keys) and leaves a transcript, screenshots, a video and a run record as evidence. Use when verifying the app, after a change to its activity, layout, texts, styles or build, or when a change needs evidence that the counter, the todos or dark mode still work.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` attaches to the emulator that runs, installs the built app
`build/outputs/apk/debug/reference-app-debug.apk` and starts `com.example.reference` with its data
removed, as after a fresh install. It starts no emulator and never builds.

- **Needs:** `adb` on the `PATH` or in `ANDROID_HOME`, and an Android emulator that has booted. A person
  starts it: `emulator -avd <name>`; `emulator -list-avds` prints the names. With several running, a
  drive refuses to choose: stop all but one.
- **Driven on:** the image `system-images;android-36;default;arm64-v8a` (Android 16) with the device
  profile `medium_phone`, headless (`emulator -avd <name> -no-window -no-audio`).
- **Ready:** `launch` returns once Android reports the activity as started.
- **Time:** a launch takes about ten seconds, the longest drive (`dark-mode`) under a minute, below the
  300 seconds the runner allows.
- **Environment:** the app reads no variable, uses no network, has no secret and no sign-in.
- **Data:** the count and the todos live in memory, the dark-mode setting in the app's preferences on the
  emulator; every run starts with them removed.
- **Side by side:** two drives never run at the same time on one emulator: they share the app and the
  screen.

## Doctor

`aletha verify doctor` lints this folder, then checks, without changing anything:

- `<file> is missing`: a build input is gone; restore it with the `git restore` it names.
- `build/outputs/apk/debug/reference-app-debug.apk is missing`, or older than a file it is built from:
  run `./gradlew --no-daemon assembleDebug`. That needs a JDK 21 and an Android SDK in `ANDROID_HOME` with
  `platforms;android-36` and `build-tools;36.0.0`.
- `adb is not on the PATH and not in ANDROID_HOME`: install Android's platform tools.
- `no emulator runs`: start one, as `Launch` says.

`adb devices` starts the server of `adb` when none runs; it stays, as after any use of `adb`.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers use `aletha drive mobile`. Their handles are the texts on the screen, as
`aletha drive mobile snapshot` prints them and `src/main/res/values/strings.xml` sets them: `Add`,
`New todo`, `Dark mode`. After each action they compare the whole screen, so an element too much fails
as well as a missing one.

After a change to the app, build first: a drive installs the APK, not the sources.

## Evidence

- **Transcript:** a drive prints every call with its label, command, output and exit code.
- **Run record:** `--record` writes `features/<feature>.run.json` after a pass; commit it.
- **Screenshots and the video:** the drivers save them with fixed names, which the next run replaces, in
  `.aletha/.cache/drive/<session>/` at the top of the repository. The runner prints one `artifact:` line
  for each before its verdict. `.gitignore` has to name `.aletha/.cache/`.

This repository has no `.aletha/policy.json`, so `aletha evidence` does not run here: a drive's proof
is its transcript and its run record.

A proof meets this standard: the real user path (taps, typed text and keys on the built app), not an
internal setter; the action and the resulting state, not only the last screen; side effects checked
beside what is visible, here the setting that survives a restart; a mock only where production already
has a boundary to an outside system, and this app has none.

## Cleanup

The runner stops the app and a running video when a drive ends, however it ends; run
`aletha verify cleanup` after a run that was killed. It does the same for the session that run left, and
nothing else.

What stays: the emulator, which a person started and stops (`adb emu kill`); the installed app, which
`adb uninstall com.example.reference` removes; `build/`, which the next drive uses; and the evidence
folder `.aletha/.cache/drive/`. Once nobody needs its files, a person runs
`rm -rf .aletha/.cache/drive/verify-reference-app-*`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

`app.mjs` exports, for the drivers:

- `mobile(ctx, label, args, expect = {})`: runs `aletha drive mobile` with `args` in the session of the
  run; `expect` is `{ exit, includes, excludes }`. Resolves to `{ code, out }`.
- `screen(ctx, label, state = {})`: fails unless the whole screen is that of the app in `state`,
  `{ count = 0, field = "", refused = false, todos = [], dark = false }`.
- `restart(ctx)`: starts the app again without removing its data.
- `noCrash(ctx)`: fails when the app's log since its launch holds a crash or lacks its ready line.
