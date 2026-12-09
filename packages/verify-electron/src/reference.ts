/** The generator's `references/electron.md` (#374): what differs for an Electron app. */
export const reference = `# Electron

What differs for an app built with Electron; everything else is in \`web.md\`. An Electron app is a
Chromium with a main process in front of it. No driver starts it: \`launch\` starts the app itself
with a debugging port, and each driver puts a \`drive web\` session on the running app with
\`aletha drive web attach\`. From there on the session takes the actions of \`web.md\` unchanged.

Measured on Electron 45.4 with pnpm on macOS. Nothing here was run on Linux or Windows: the part
about the Linux display says what follows from the runner's environment and is marked so. Check
each point against the version the lockfile names: drive the app once through the runner with the
switches below and a driver that only attaches and takes a snapshot (\`SKILL.md\`, step 3).

## What \`launch\` starts

The app's own Electron, through the repository's start script, with two switches of Chromium:

- \`--remote-debugging-port=0\` opens a DevTools port the system picks. The app prints the port on
  its standard error, after an empty line and before it opens its window:

  \`\`\`text
  DevTools listening on ws://127.0.0.1:59620/…
  \`\`\`

  That line is the ready line. \`launch\` reads the port from it and never fixes one: two instances
  then run side by side, and nothing collides with a port another app holds.

- \`--user-data-dir=<folder>\` with a folder from \`await ctx.tempDir()\`. Everything the app's
  Chromium keeps (\`localStorage\`, cookies, caches) lives there, and the runner removes the folder
  after the run. Without the switch the app used the folder of the person's own installation of
  it, under the user's application data, and left the run's state there. Two instances with a
  folder each ran side by side; two on one folder both started and the second logged disk cache
  errors, so every launch takes a folder of its own.

A start script that is \`electron .\` passes both on with pnpm
(\`pnpm run start --remote-debugging-port=0 --user-data-dir=<folder>\` printed the ready line).
With another package manager or a start script that wraps Electron in another tool, drive it once
and read the start block of the transcript: whether the ready line came; if the switches do not
arrive, run the Electron of the repository on the app's folder instead
(\`<package manager> exec electron . …\`).

\`launch\` resolves to the address of the port as \`url\`, and to the \`stop\` that \`ctx.start\` gave:

\`\`\`js
export async function launch(ctx) {
  const profile = await ctx.tempDir();
  // After these: the app's own switch for starting without showing its window, if it has one.
  const start = ["pnpm", "run", "start", "--remote-debugging-port=0", \`--user-data-dir=\${profile}\`];
  const [command, ...args] = process.platform === "linux" ? ["xvfb-run", "-a", ...start] : start;
  const electron = await ctx.start(command, args, {
    ready: /^DevTools listening on ws:\\/\\/127\\.0\\.0\\.1:(\\d+)\\//,
  });
  return { url: \`http://127.0.0.1:\${electron.match[1]}\`, stop: electron.stop };
}
\`\`\`

\`url\` is the DevTools endpoint, not a page: it is what \`attach\` takes, and a driver never hands it
to \`open\`. The app loads its page itself, from its own files.

## The driver attaches

Every driver begins with \`attach\` in place of \`open\`:

\`\`\`js
export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("attach to the app", ["attach", app.url]);
  await web("the window shows the app", ["snapshot"], { includes: ['heading "Tasks"'] });
}
\`\`\`

- \`attach\` takes exactly \`http://127.0.0.1:<port>\`: a DevTools port gives full control of the
  app, so only an address of this machine is accepted, and the same address with a path was
  refused.
- \`attach\` waits until the app has a window, 30 seconds unless it gets \`--timeout <seconds>\`, and
  for the page to have loaded. The ready line comes before the window, and the driver adds no
  wait of its own: the first \`snapshot\` after \`attach\` showed the loaded page in every run.
- What the page logged before the session was attached is in \`console\` as well.
- The session works on the app's one window. The handles, the assertions and the recordings are
  those of \`web.md\`; \`snapshot\`, \`click\`, \`fill\`, \`press\`, \`console\`, \`screenshot\`, \`video\`,
  \`trace\`, \`reload\`, \`style\`, \`perf\` and \`metrics\` were run on an attached app, in a window that
  was not shown. The last four, measured on an app whose page keeps a counter in memory and a
  dark-mode setting in \`localStorage\`, answered as follows.
- \`reload\` loads the app's page again in its window and prints \`ok: reload\`. The window and the
  app's processes stay (the same processes ran before and after, and the DevTools address still
  answered), and the session goes on without a new \`attach\`. As on a web page, what the page kept
  in memory starts over (\`button "Count: 1"\` became \`button "Count: 0"\`) and what it stored stays
  (the setting kept in \`localStorage\` was still checked and its colours still applied), and every
  ref is a new one (\`e12\` became \`f1e12\`). It is how a driver shows a promise about the page
  loading again, and \`SKILL.md\` step 3 says how it shows that the reload happened; a promise
  about the next start of the app stays out of reach (below).
- \`style\` reads the colour from the element the stylesheet sets it on, as \`web.md\` says. The app's
  rules were \`:root { … }\` and \`:root.dark { … }\`: \`style html background-color\` printed
  \`rgb(255, 255, 255)\`, and \`rgb(26, 26, 26)\` after the setting was switched on, while
  \`style body background-color\` printed \`rgba(0, 0, 0, 0)\` in both states. \`color\` is inherited,
  so \`style body color\` printed the same as \`style html color\` (\`rgb(240, 240, 240)\` when dark).
- \`perf start\` and \`perf stop\` record the page's trace into the session's output directory, as
  on the web. Around one click the file was 626 KB, with no action 148 KB. A second \`perf start\`
  was refused with the line of \`web.md\`.
- \`metrics\` counts what the page holds, as on the web. On that app, freshly started, it printed
  \`Nodes 58\` and \`JSEventListeners 16\` after \`attach\`, and the same after each of five reloads in
  a row; the first \`click\` or \`style\` after a load made them \`Nodes 60\` (59 after \`style\`) and
  \`JSEventListeners 29\` until the next \`reload\`: as \`web.md\` says, the driver's own actions count.
  They also outlive the session: a session whose last action was a \`style\` after a reload left 29
  listeners, and a second \`attach\` without a reload in between read 42 before any action of its
  own. A driver attaches once to an app its run just started, so its counts start from the fresh
  ones. \`--max\` and the counter without a budget answered as \`web.md\` shows.

## \`close\`, and who stops the app

\`aletha drive web close\` ends the session, not the app: the app kept running with its window in
the state the session left, and a second \`attach\` to the same address found the page as it was (a
counter still counted, a box still checked). The runner closes the session of a run as it does for
a web app, so a driver never calls \`close\`.

The app is stopped by the runner alone, through the \`stop\` that \`launch\` returned: it ends the
process \`ctx.start\` started and every process of its group, which are Electron's own helper
processes as well. A driver never quits the app, by a menu, a shortcut or a call in the page, and
never ends a process itself.

At the end of a run the runner stops the app first and closes the session after it. The
transcript of a passing run therefore ends like this, and none of it is a failure: the block
\`stop <command>\` holds \`… Electron exited with signal SIGTERM\` and, when a package manager
started it, that manager's line about a failed command, with \`exit 1\`; the session went away
with the app, so the block that closes it says \`closed: session <name> was not open\`. No process
of the app was left after a run.

So the app lives exactly as long as one run, and every run starts it anew with a new profile.
What a feature promises about the next start of the app (a setting that is still there after the
app was quit and opened again) no driver can show: a driver cannot start the app a second time.
Step 3 of the generator says what becomes of such a feature.

## The window

A verification run should not put a window on the screen of the person at the machine. Look in
the main process's code for how the window is created (\`new BrowserWindow({ … })\`, its \`show\`
option) and for a switch or an environment variable the app itself reads to start without showing
it; when it has one, \`launch\` passes it. Never change the app to give it one: without it the
window shows during a drive, and the skill's \`Launch\` says so.

A window that is not shown is driven like a shown one. In such a window \`snapshot\`, \`click\`,
\`fill\`, \`press\`, \`console\` and \`screenshot\` worked, and a \`video\` and a \`trace\` started after a
\`screenshot\` recorded normally. A shown window was attached to and read the same way.

A page of an Electron app often has a Content-Security-Policy that allows no inline styles
(\`style-src 'self'\`). What \`video chapter\` does to the console of such a page, and where a driver
that records a video asserts \`console error\` then, is in \`web.md\` under \`Evidence\`.

## The display on Linux

Not run; this is what follows from how a run is started. Electron needs a display on Linux, and
the runner passes no \`DISPLAY\` to what a skill starts. So on Linux \`launch\` starts the app under
a virtual display, \`xvfb-run -a <the start command>\`, as in the example above, and \`doctor\`
checks that \`xvfb-run\` is on the path and names the package that brings it (\`xvfb\` on Debian and
Ubuntu). The first drive on a Linux machine shows whether more is needed; until one has passed
there, the skill's \`Launch\` says that the Linux start is unproven.

## \`doctor\`

Two things, each with the command of the repository's package manager as its fix; on Linux
\`xvfb-run\` as well, as the section above says:

- The dependencies are installed.
- Electron's binary is there. It is no package: the \`electron\` package downloads it in an install
  script, and an install that runs no scripts leaves it out. The file
  \`node_modules/electron/path.txt\` names the executable below \`node_modules/electron/dist/\`;
  the binary is there when both exist. The fix is the package's own installer,
  \`<package manager> exec install-electron\`.

Check the binary in \`doctor\` and never leave it to the start: started without it, Electron's
launcher printed \`Downloading Electron binary...\`, fetched it and then started the app. A \`launch\`
that installs is what \`doctor\` exists to prevent.

\`\`\`js
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

export function doctor(ctx) {
  const electron = join(ctx.root, "node_modules/electron");
  if (!existsSync(electron)) {
    ctx.fail("dependencies are not installed; run pnpm install --frozen-lockfile");
  }
  const pathFile = join(electron, "path.txt");
  if (
    !existsSync(pathFile) ||
    !existsSync(join(electron, "dist", readFileSync(pathFile, "utf8")))
  ) {
    ctx.fail("Electron's binary is not installed; run pnpm exec install-electron");
  }
  const onPath = (name) =>
    (process.env.PATH ?? "").split(delimiter).some((folder) => existsSync(join(folder, name)));
  if (process.platform === "linux" && !onPath("xvfb-run")) {
    ctx.fail("xvfb-run is not on the path; install the package xvfb");
  }
}
\`\`\`

An app that is bundled or compiled before it starts gets its build checked as \`web.md\` and the
generator's \`SKILL.md\` say for any build.

## What is not driven

- **The main process.** A session sees the page. What the main process does shows where it
  reaches the page (the answer to a call the preload script exposes, a value it sends to the
  window), and that is where a driver asserts it. Such an answer can arrive after the page
  loaded: after \`attach\` and after a \`reload\` the driver asserts it with the loop of snapshots of
  \`web.md\`. What the app prints after its ready line is in the run's transcript, in the block the
  runner writes when it stops the app; a driver cannot read it.
- **What is not a page.** The application menu, a native dialog (open, save, message box), the
  tray, a notification: no snapshot shows them and no action reaches them. A feature that needs
  one is a journey the driver cannot finish.
- **A second window.** The session was only run on apps with one window. Treat a feature that
  lives in a second window, or in one the app opens later, as not drivable until you have seen a
  snapshot of it.

## What goes into the generated skill

- \`Launch\`: the start command with both switches, the app's own way to start without showing its
  window or that it has none, the ready line, that the profile is a temporary folder, that a
  second instance may run beside it, the virtual display on Linux and whether a drive has passed
  there.
- \`Doctor\`: the install and the Electron binary, each with its command, and \`xvfb-run\` on Linux.
- \`Drive\`: that every driver attaches to the running app and never opens a URL, and that the
  runner stops the app.
- \`Cleanup\`: that closing the session leaves the app running and the runner's stop ends it, and
  what the end of a transcript looks like.
- Each map's \`Gotchas\`: what the feature has in the main process and where the page shows it.
`;
