/** The generator's `references/angular.md` (#1146): what #820's run taught about an Angular app. */
export const reference = `# Angular

What differs for an app built with the Angular CLI; everything else is in \`web.md\`. Measured on
one app: Angular 22.3 (\`@angular/core\` 22.3.2, \`@angular/cli\` and \`@angular/build\` 22.3.0 with the
\`@angular/build:application\` builder, TypeScript 6.0) and pnpm 11.25, with signals and no zone.js,
no router and no server rendering. The last section says which points were that app's and are no
default of Angular. Check each one against the repository: run its build once and the start
through the runner (\`SKILL.md\`, step 3), and read their output.

## The Node.js version the CLI accepts

The Angular CLI checks the Node.js version before it does anything else, so on a version it
refuses no \`ng\` command runs and no build appears. \`@angular/cli\` 22.3.0 refuses Node.js older
than 22.22.3 or 24.15.0. Measured: it refused 24.14.1, and built with 24.23.0.

- Read the range from the lockfile before the first build: its entry of \`@angular/cli\` records
  the \`engines\` of the release (in \`pnpm-lock.yaml\` for 22.3.0:
  \`node: ^22.22.3 || ^24.15.0 || >=26.0.0\`). Compare \`node --version\` with it, then run the build
  once to see that the running Node.js is accepted. A newer Node.js of the same series is the
  fix, never another CLI version: the lockfile decides that.
- Write the version into \`Launch\` as a minimum of its series next to the package manager's
  version (\`Node 24.15 or later in the 24 series and pnpm 11.25.0\`), not as the one version the
  build happened to run with.
- \`doctor\` of the measured skill did not check the Node.js version; the build is where a refused
  one shows.

## Analytics off for every \`ng\`

A verification run sends nothing and does not rely on how a machine or a repository was set up,
so \`NG_CLI_ANALYTICS=false\` goes to every \`ng\` process, also where \`angular.json\` holds
\`cli.analytics: false\` (the measured app had both):

- in front of the build command wherever the skill names it, \`Launch\`, \`Doctor\` and every fix
  that \`doctor\` prints, a rebuild that repairs a stale build included:
  \`NG_CLI_ANALYTICS=false pnpm run build\`. The run's minimal environment does not hold the
  variable, and neither does the shell of the person who reads the fix;
- in the \`env\` of a \`ctx.start\` that runs \`ng\`, if the skill has one. The measured skill has
  none: its \`launch\` starts no \`ng\` process.

## Build with the repository's script

Use the build the package manifest names (\`pnpm run build\`, which was \`ng build\`), not an \`ng\`
call of your own with options: the script and the default configuration of \`angular.json\`
(\`production\` with \`outputHashing: all\` in the measured app) are what users get. The build is not
part of \`launch\`: \`doctor\` checks that it is there and current and names the build command as
the fix.

Do not assume a preview script. The measured app had none, and the Angular CLI has no command
that serves a finished build. Its \`start\` script was \`ng serve\`, the development server, whose
default configuration in \`angular.json\` was \`development\`, without optimisation and with source
maps: a driver written against it asserts a build no user gets. Its third script was the
repository's own smoke check, which builds and then serves the browser output from a few lines
of Node.js. It is no preview server, since it stops when its check is done, but where a
repository has such a script, read the serving recipe from it.

## Serve the configured browser output

- Resolve the folder, do not assume one. \`angular.json\` names \`outputPath\` in the options of the
  project's \`build\` target, and the \`application\` builder wrote the browser's files into
  \`<outputPath>/browser/\` (\`dist/browser/\` for \`outputPath: "dist"\`). After the build, the folder
  that holds \`index.html\` is the one to serve.
- Serve it through the runner with a server that needs nothing but Node.js: \`ctx.start\` runs
  \`node --input-type=module -e <server>\` with \`cwd\` set to that folder. No package is added to
  the repository for it.
- Listen on \`127.0.0.1\` and port 0: the system picks a free port, so two drives of different
  features run side by side and nothing collides with a port another app holds.
- Print the address as one line once the server listens. That line is the ready line, and
  \`launch\` reads the URL from its match, never from a constant.
- Send \`text/javascript\` for \`.js\` and \`text/css\` for \`.css\`. The build's \`index.html\` loads its
  bundles as module scripts, which a browser runs only when they are served as JavaScript, and
  applies a stylesheet only when it is served as CSS; with a wrong type the page stays empty.
- Return the \`stop\` of that \`ctx.start\` and nothing else. The runner then stops that server and
  only it; nothing is stopped by name or by port.

The server and \`launch\` of the measured skill:

\`\`\`js
import { join } from "node:path";

// doctor(ctx) is the function the next section describes, in the same file.
const browser = "dist/browser";

const serve = \`
  import { readFile } from "node:fs/promises";
  import { createServer } from "node:http";
  import { extname } from "node:path";
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
  const server = createServer(async (req, res) => {
    const path = req.url === "/" ? "/index.html" : req.url;
    if (!/^\\\\/[\\\\w.-]+\\\\.(html|js|css)$/.test(path)) return res.writeHead(404).end();
    const data = await readFile("." + path).catch(() => null);
    if (!data) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": types[extname(path)] }).end(data);
  });
  server.listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port));
\`;

export async function launch(ctx) {
  doctor(ctx);
  const server = await ctx.start("node", ["--input-type=module", "-e", serve], {
    cwd: join(ctx.root, browser),
    ready: /^(http:\\/\\/127\\.0\\.0\\.1:\\d+)$/,
  });
  return { url: server.match[1], stop: server.stop };
}
\`\`\`

It answers \`/\` and the \`.html\`, \`.js\` and \`.css\` files directly in the folder, and 404 for every
other path: enough for that build, and nothing of the repository outside the folder can be
requested. Widen the path check and the table of types to what the repository's build holds.

## What \`doctor\` reads

\`doctor\` only reads: it installs nothing, builds nothing and starts nothing, and each failure
names what is missing or stale and the command that fixes it.

- **Dependencies.** The package manifest, the lockfile and, with pnpm, the workspace file are
  there, and every package the manifest lists under \`dependencies\` and \`devDependencies\` has its
  \`node_modules/<name>/package.json\`. The fix is the repository's install command
  (\`pnpm install --frozen-lockfile --ignore-scripts\` in the measured app).
- **The build is there.** The browser folder holds \`index.html\`, the page names at least one
  script, and every \`.js\` and \`.css\` file its \`src\` and \`href\` attributes name exists. The names
  carry a hash of their content (\`main-<hash>.js\`), which changes with the sources: read them
  from \`index.html\`, never write one into the skill. The fix is the build command, with the
  variable in front.
- **The build is current.** Take the oldest modification time among \`index.html\` and the files it
  names, so a build that was only partly written counts as old. Compare it with the newest time
  below each input: the source folder (\`sourceRoot\`; every file and every folder below it, since
  a removed file leaves a time only on its folder), \`angular.json\`, the TypeScript configuration
  the build target names (\`tsConfig\`), the package manifest and the lockfile. An input newer than
  that time fails with the rebuild as the fix (\`build predates src; run <the build command>\`).
- **A missing input** (a source folder or configuration file that is gone) fails too: the fix is
  to restore it, then the install or the build it belongs to.

## Cleanup

- The runner stops the server \`launch\` returned however a drive ends, and \`aletha verify cleanup\`
  does it after a run that was killed. No \`ng\` process runs during a drive, so there is no other
  process to look for.
- The build stays: the next drive and \`doctor\` use it. Say so in \`Cleanup\`, and that removing it
  means building again.
- The measured app turned the CLI's build cache off in \`angular.json\`
  (\`cli.cache.enabled: false\`), and its build wrote only below the output folder. Run
  \`git status\` after the first build and name in \`Cleanup\` whatever else the repository's build
  leaves.

## Measured on one app, no default

- The Node.js minimums are those of \`@angular/cli\` 22.3.0. Another release has its own.
- \`dist/browser/\` follows from \`outputPath: "dist"\` and the \`application\` builder. Another
  builder, an \`outputPath\` written as an object, server rendering or several locales put the
  files elsewhere; none of these was measured.
- The build held \`index.html\` and hashed \`.js\` and \`.css\` files in one folder: no images, fonts or
  other assets, no file in a subfolder and no lazily loaded chunk, which \`index.html\` would not
  name. The server and the check of the build cover exactly that.
- The app had no router. An app with one answers a path such as \`/settings\` from \`index.html\`;
  the measured server answers it 404, and what a driver needs for it was not measured.
- \`pnpm install --frozen-lockfile --ignore-scripts\`, \`pnpm run build\` and the workspace file are
  pnpm's and that app's: its workspace file declined the install scripts of four packages, and
  the build needed none of them. Take the commands from the repository's manifest and lockfile.
- \`src\` and \`tsconfig.json\` were that app's \`sourceRoot\` and \`tsConfig\`. A workspace with several
  projects or a library has more inputs: read them from \`angular.json\`.
- What the CLI does when neither \`angular.json\` nor the variable turns analytics off was not
  measured.
- No run served a wrong content type. That the build's \`index.html\` loads its bundles as module
  scripts, and what a browser does with a script or a stylesheet of another type, is how browsers
  work and was not measured: read the built \`index.html\`, and \`console error\` when a page stays
  empty.
- The build took under two seconds and a drive about three, the browser's start included. Three
  features passed with a \`snapshot\` directly after each \`click\`, \`press\` and \`reload\`: a
  counter, a list with a validation alert, and a setting in \`localStorage\` whose colours \`style\`
  read from \`html\`.
`;
