---
name: verify-reference-app
description: Drives the web page and the health route of the Aletha reference app (Spring Boot, one jar) the way a user does, in a headless Chromium, and leaves a transcript, screenshots and a run record as evidence. Use when verifying the app, after a change to its page, styles, script, controller or build, or when a change needs evidence that the counter, the todos, dark mode or /api/health still work.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` starts the built jar, `java -jar target/reference-app.jar`, as `smoke.mjs` does, with
`--server.port=0 --server.address=127.0.0.1`: the system picks a free port and the server listens on
this machine only. It never builds.

- **Needs:** Java 21 or newer on the `PATH` (`java.version` in `pom.xml`, `.java-version`). A run has
  no `JAVA_HOME`.
- **Ready line:** `Started ReferenceApplication in … seconds`. The port comes from the line before
  it, `Tomcat started on port … (http)`.
- **Time:** a start takes one to two seconds, the longest drive (`dark-mode`) under a minute, well
  below the 300 seconds the runner allows.
- **Environment:** the app reads no variable, has no secret and no sign-in.
- **Data:** the server stores nothing. The count and the todos live in the open page, the dark-mode
  setting in the browser's `localStorage`; every run opens a browser with an empty profile. Tomcat's
  work folders go to a temp folder of the run (`-Djava.io.tmpdir`).
- **Side by side:** two instances may run at once, each on its own port. Two drives of the same
  feature may not: they share one browser session, and the second closes the browser of the first.
- **Origins:** the page loads only from its own origin.

## Doctor

`aletha verify doctor` lints this folder, then checks, without changing anything:

- `no Java 21 or newer on the PATH`: install a JDK 21 and put its `bin` folder on the `PATH`.
- `target/reference-app.jar is missing`: run `./mvnw -B clean package -DskipTests`.
- `target/reference-app.jar is older than <file>`: a file below `src/` or `.mvn/`,
  `pom.xml` or `mvnw` changed after the build; run the same command. Keep the `clean`: without it a
  removed resource stays in the jar.
- `<file> is missing`: a build input is gone; restore it with the `git restore` it names.

The first build on a machine downloads Maven and the libraries. `doctor` does not check for the
browser: the first `open` of a drive reports a missing Playwright or Chromium with the command that
installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers of the page use `aletha drive web`. Their handles are roles with accessible names, as
`aletha drive web snapshot` prints them and `src/main/resources/static/index.html` sets them, for
example `role=textbox[name="New todo"]`. They assert the snapshot before and after each action,
computed colours with `style`, and an empty error console at the end. The driver of `/api/health`
uses no browser: it sends the request and compares the whole answer.

After a change to the app, build first: a drive runs the jar, not the sources.

## Evidence

- **Transcript:** a drive prints every call with its label, command, output and exit code.
- **Run record:** `--record` writes `features/<feature>.run.json` after a pass; commit it.
- **Screenshots:** the drivers of the page save PNGs with fixed names, which the next run replaces,
  in `.aletha/.cache/drive/<session>/` at the top of the repository. The runner prints one
  `artifact: screenshot <path>` line for each before its verdict. The line `.aletha/.cache/` in
  `.gitignore` keeps them out of git.

This repository has no `.aletha/policy.json`, so `aletha evidence` does not run here: a drive's proof
is its transcript and its run record.

A proof meets this standard: the real user path (the clicks and keys, the built jar), not an internal
setter or a test-only endpoint; the action and the resulting state, not only the last screen; side
effects checked beside what is visible, here the setting that survives a reload; a mock only where
production already has a boundary to an outside system, and this app has none.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed. It
stops the process groups, closes the browser session and removes the temp folders that run left, and
nothing else.

The app writes nothing to disk that outlives a run. What stays is `target/`, which the next drive
uses, and the evidence folder `.aletha/.cache/drive/`: neither the runner nor `cleanup` removes it,
and it grows by a few small files with every run. Once nobody needs the files, a person runs
`rm -rf .aletha/.cache/drive/verify-reference-app-*`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

`app.mjs` exports, for the drivers:

- `web(ctx, label, args, expect = {})`: runs `aletha drive web` with `args` in the session of the
  run; `expect` is `{ exit, includes, excludes }`. Resolves to `{ code, out }`.
- `texts(ctx, out, role)`: the text of each element of `role` in the snapshot `out`, in order, `""`
  for one without text. Fails the drive on a line it cannot read; extend it then.
