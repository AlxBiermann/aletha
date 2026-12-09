/** The generator's `references/next.md` (#373): what differs for a Next.js app. */
export const reference = `# Next.js

What differs for an app built with Next.js; everything else is in \`web.md\`. Measured on Next.js
16.4 with the App Router and pnpm. Check each point against the version the lockfile names: run
the build once and the start through the runner (\`SKILL.md\`, step 3), and read their output.

## Build, then start

Next.js has two servers. Drive the built one.

- \`next build\` writes the build into the folder \`distDir\` of \`next.config.*\` names (\`.next\`
  without that key), then \`next start\` serves it. This is what users get, and every route answers
  at once.
- \`next dev\` compiles a route when it is first requested (the first request for a page took
  seconds where the built app took milliseconds), writes into \`<distDir>/dev\`, logs every request,
  and adds a \`button "Open Next.js Dev Tools"\` to every snapshot and two messages of its own to
  \`console\`. A driver written against it asserts things the built app does not have.

The build is not part of \`launch\`: it takes far longer than a start and is the same for every
drive. \`doctor\` checks that it is there and current, and names the build command as the fix; for
missing dependencies it names the package manager's install command
(\`pnpm install --frozen-lockfile\`).

- The build is there when \`<distDir>/BUILD_ID\` exists; \`next build\` writes that file anew each
  time, so its modification time is the time of the build.
- It is current when nothing it was built from is newer than \`BUILD_ID\`: the folders with the
  routes and components (\`app/\`, \`pages/\`, \`src/\`, \`public/\`, whichever the repository has), the
  \`next.config.*\` file, the package manifest and the lockfile. Compare the modification time of
  every file and of every folder below them: a file that was removed or renamed keeps no time of
  its own, but its folder gets a new one. \`doctor\` only compares times; it never builds.
- Check the build in \`doctor\` and never leave it to the start: \`next start\` without a build
  prints its usual ready line first and only then fails with
  \`Could not find a production build in the '<distDir>' directory\` and exit code 1. A \`launch\`
  that waits for the ready line would hand a dead address to the driver.

## Telemetry

Next.js collects anonymous telemetry in \`next build\`, \`next start\` and \`next dev\` unless the
environment holds \`NEXT_TELEMETRY_DISABLED=1\`; \`next.config.*\` has no key for it, and
\`next telemetry status\` prints what holds on this machine. A verification run sends nothing and
does not rely on how a machine was set up, so the variable goes to every Next.js process:

- into the \`env\` of the \`ctx.start\` that runs \`next start\`;
- in front of the build command wherever the skill names it (the fix of \`doctor\`, \`Launch\`,
  \`Doctor\`): \`NEXT_TELEMETRY_DISABLED=1 <the build command>\`. The run's minimal environment does
  not hold it, and neither does the shell of the person who reads the fix.

## Host, port and the ready line

\`next start -H <host> -p <port>\` takes both as options. pnpm hands options after the script's
name on to a \`start\` script that is \`next start\` (\`pnpm run start -H 127.0.0.1 -p 0\`); with
another package manager drive it once and read in the start block what reached \`next\`.
\`-H 127.0.0.1\` keeps the server on the loopback interface. \`-p 0\` lets the system choose a free
port, and the server prints the port it got, so two instances run side by side and nothing
collides with a port another app holds. Its output:

\`\`\`text
▲ Next.js 16.4.6
- Local:         http://127.0.0.1:49455
- Network:       http://127.0.0.1:49455
✓ Ready in 242ms
\`\`\`

The address and the ready line are two lines, and \`ready\` matches one line. Wait for the last
one and read the address from the \`output\` that \`ctx.start\` resolves with, which holds every line
up to it. With pnpm:

\`\`\`js
const server = await ctx.start("pnpm", ["run", "start", "-H", "127.0.0.1", "-p", "0"], {
  env: { NEXT_TELEMETRY_DISABLED: "1" },
  ready: /Ready in \\d+/,
});
const local = /Local:\\s+(http:\\/\\/\\S+)/.exec(server.output);
if (local === null) ctx.fail("next start printed no Local address before its ready line");
return { url: local[1], stop: server.stop };
\`\`\`

The start block of the transcript holds pnpm's own lines before \`next start\` (\`Already up to date\`,
\`Done in 229ms using pnpm v11.25.0\`), and every stop block of a passing run ended with
\`[ELIFECYCLE] Command failed with exit code 143.\` and \`exit 143\`, the exit of a process stopped by
SIGTERM: no failure.

\`next start\` reads no data directory and writes nothing into the checkout, so \`launch\` needs no
\`ctx.tempDir()\` unless the app itself keeps data.

## Server and client rendering, as a driver sees them

- A page is rendered on the server first, also a component marked \`"use client"\`: the HTML holds
  its initial state, and the browser's code takes over afterwards. \`snapshot\` after \`open\` shows
  the page with its roles and names either way, and a click directly after \`open\` reached the
  component in every run measured.
- What a component reads only in the browser (\`localStorage\`, the window) is not in the server's
  HTML. It appears after an effect has run: the state a snapshot shows right after a page was
  loaded can be the server's default. A state that differs from that default (a box checked after
  a reload) is asserted with the loop of snapshots \`web.md\` describes. A state that equals it (a
  box left unchecked, which must also survive a reload) is part of the promise all the same and
  is driven too: first make an action that only the browser's code answers (a click that changes
  the page) and assert its result, then assert the state; the effects of the load have run by
  then. Measured: an app that did not store the unchecked state showed the box checked again
  after a reload and such a click in each of the 3 runs measured.
- Every page of the App Router holds an empty \`alert\` at the end of its snapshot (the route
  announcer). Never assert that an \`alert\` is there or is gone; assert the text of the one you
  mean, and its absence with \`excludes\` on that text.

## Routes

\`next build\` ends with the list of routes and how each is rendered: \`○\` prerendered as static
content, \`ƒ\` rendered on the server for every request. Take the features from that list and from
the files behind it: \`app/**/page.*\` is a page, \`app/**/route.*\` a route handler.

A route handler is an HTTP interface without a page: its users are programs. Its driver needs no
browser session. It requests the route from \`app.url\` with \`ctx.run\` and a client the machine has
and asserts the status, the content type and the body, also for a method the handler does not
export (the server answered 405 by itself, without a content type and with an empty body, which
\`JSON.stringify\` prints as \`""\` where a plain body prints nothing: \`405 null ""\`):

\`\`\`js
export default async function drive(ctx, app) {
  const request = \`const r = await fetch(process.argv[1]); console.log(r.status, r.headers.get("content-type"), JSON.stringify(await r.text()));\`;
  await ctx.run("node", ["--input-type=module", "-e", request, \`\${app.url}/api/health\`], {
    label: "the route answers",
    includes: ['200 application/json "{\\\\"ok\\\\":true}"'],
  });
}
\`\`\`
`;
