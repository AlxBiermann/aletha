// Driver of features/reference-solid.md: `aletha drive web` against a production build of the
// reference fixture fixtures/reference/solid/ (docs/architecture/reference-fixtures.md).
// Needs the fixture's own install; builds with its Vite into a temp dir and serves the build from
// this process on 127.0.0.1, port 0, so no dev or preview server is left running.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, rmdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { BIN, DriveFailure, ENV, FIXTURES, ROOT, makeTempDir, node } from "../scripts/drive.mjs";

export const fixtures = ["reference/solid/package.json", "reference/solid/pnpm-lock.yaml"];

const APP = join(FIXTURES, "reference/solid");
const VITE = join(APP, "node_modules/vite/bin/vite.js");
const INSTALL = "pnpm --dir fixtures/reference/solid install --frozen-lockfile --ignore-scripts";
/** A session of this run only; printed as `<session>`. */
const SESSION = `reference-solid-${process.pid}`;
/** Where `aletha drive web` keeps the session's files by default. */
const OUT = join(ROOT, ".aletha/.cache/drive", SESSION);
const PLAYWRIGHT = join(ROOT, "node_modules/.bin/playwright");
/** The CLI's environment: no fake Playwright and no Playwright test hooks from the caller. */
const DRIVE_ENV = Object.fromEntries(
  Object.entries(ENV).filter(
    ([key]) => !/^(ALETHA_PLAYWRIGHT$|PWTEST_|PLAYWRIGHT_CLI_SESSION$)/.test(key),
  ),
);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
};
/** The page's background in light and in dark mode (`src/styles.css`). */
const LIGHT = "rgb(255, 255, 255)";
const DARK = "rgb(26, 26, 26)";

/** Builds the fixture with its own Vite into a fresh temp dir; returns the build directory. */
function build() {
  if (!existsSync(VITE)) {
    throw new DriveFailure(`the fixture is not installed: run \`${INSTALL}\` first`);
  }
  const dist = join(makeTempDir(), "dist");
  console.log("## build the fixture for production");
  console.log("$ vite build --outDir <temp dir> --emptyOutDir");
  const { code, stdout, stderr } = node([VITE, "build", "--outDir", dist, "--emptyOutDir"], APP);
  console.log(`exit ${code}`);
  if (code !== 0) throw new DriveFailure(`vite build exited ${code}:\n${stdout}${stderr}`);
  if (!existsSync(join(dist, "index.html")))
    throw new DriveFailure("vite build wrote no index.html");
  console.log("ok\n");
  return dist;
}

/** Serves the files of `dir` on 127.0.0.1 at an ephemeral port; resolves to `{ server, origin }`. */
function serve(dir) {
  const server = createServer((request, response) => {
    const path = normalize(new URL(request.url, "http://localhost").pathname);
    const file = join(dir, path === "/" ? "index.html" : path);
    if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

/** Runs `command args` in ROOT without blocking the server; resolves to `{ code, out }`. */
function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, env: DRIVE_ENV });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

/** Replaces the run's port and session name, so transcripts are identical between runs. */
const stable = (text, origin) =>
  text.replaceAll(origin, "<origin>").replaceAll(SESSION, "<session>");

/**
 * Runs `aletha drive web <args> --session <session>`, prints the stable transcript and fails
 * unless it exits 0, its output contains every `includes` text and none of the `excludes` texts.
 * Returns the stable output.
 */
async function step(origin, { label, args, includes = [], excludes = [] }) {
  const argv = ["drive", "web", ...args, "--session", SESSION];
  const { code, out } = await run(process.execPath, [BIN, ...argv]);
  const shown = stable(out.endsWith("\n") || out === "" ? out : `${out}\n`, origin);
  console.log(`## ${label}`);
  const words = argv.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg));
  console.log(stable(`$ aletha ${words.join(" ")}`, origin));
  process.stdout.write(shown);
  console.log(`exit ${code}`);
  const problems = [
    ...(code === 0 ? [] : [`expected exit 0, got ${code}`]),
    ...includes.filter((text) => !shown.includes(text)).map((text) => `missing "${text}"`),
    ...excludes.filter((text) => shown.includes(text)).map((text) => `unexpected "${text}"`),
  ];
  if (problems.length > 0) throw new DriveFailure(`${label}: ${problems.join("; ")}`);
  console.log("ok\n");
  return shown;
}

/** The ref of the element `role "name"` in a snapshot. */
function refOf(snapshot, role, name) {
  const ref = new RegExp(`${role} "${name}"[^\\n]*\\[ref=(e\\d+)\\]`).exec(snapshot)?.[1];
  if (ref === undefined) throw new DriveFailure(`snapshot: no ref for ${role} "${name}"`);
  return ref;
}

/** The counter: one click raises `Count: 0` to `Count: 1`. */
async function driveCounter(origin, snapshot) {
  await step(origin, {
    label: "click the counter",
    args: ["click", refOf(snapshot, "button", "Count: 0")],
  });
  await step(origin, {
    label: "the counter shows 1",
    args: ["snapshot"],
    includes: ['button "Count: 1"'],
  });
}

/** The todo list: an empty Add shows the hint and adds nothing; Enter adds a todo. */
async function driveTodos(origin, snapshot) {
  await step(origin, {
    label: "Add with an empty input",
    args: ["click", refOf(snapshot, "button", "Add")],
  });
  await step(origin, {
    label: "the page asks for a todo and lists none",
    args: ["snapshot"],
    includes: ["alert [ref=", "]: Enter a todo first"],
    excludes: ["listitem"],
  });
  await step(origin, {
    label: "type a todo",
    args: ["fill", refOf(snapshot, "textbox", "New todo"), "Buy milk"],
  });
  await step(origin, { label: "Enter adds it", args: ["press", "Enter"] });
  await step(origin, {
    label: "the todo is listed and the hint is gone",
    args: ["snapshot"],
    includes: ["listitem [ref=", "]: Buy milk"],
    excludes: ["Enter a todo first"],
  });
}

/** The dark-mode checkbox: checked, the page turns dark and stays so over a reload. */
async function driveDarkMode(origin, snapshot) {
  await step(origin, {
    label: "the page starts light",
    args: ["style", "html", "background-color"],
    includes: [LIGHT],
  });
  await step(origin, {
    label: "check Dark mode",
    args: ["click", refOf(snapshot, "checkbox", "Dark mode")],
  });
  await step(origin, {
    label: "the page turns dark",
    args: ["style", "html", "background-color"],
    includes: [DARK],
  });
  await step(origin, { label: "reload the page", args: ["reload"] });
  await step(origin, {
    label: "after the reload Dark mode is still checked, the counter and todos start again",
    args: ["snapshot"],
    includes: ['checkbox "Dark mode" [checked]', 'button "Count: 0"'],
    excludes: ["listitem"],
  });
  await step(origin, {
    label: "and the page is still dark",
    args: ["style", "html", "background-color"],
    includes: [DARK],
  });
}

async function driveApp(origin) {
  await step(origin, {
    label: "open the built app",
    args: ["open", `${origin}/`],
    includes: ["opened: <origin>/ (session <session>)"],
  });
  const snapshot = await step(origin, {
    label: "snapshot shows the app's heading and controls",
    args: ["snapshot"],
    includes: [
      'heading "Aletha reference app"',
      'button "Count: 0"',
      'textbox "New todo"',
      'button "Add"',
      'checkbox "Dark mode"',
    ],
  });
  await driveCounter(origin, snapshot);
  await driveTodos(origin, snapshot);
  await driveDarkMode(origin, snapshot);
  await step(origin, {
    label: "console lists the start message",
    args: ["console"],
    includes: ["[INFO] reference app ready"],
  });
  await step(origin, {
    label: "close ends the session",
    args: ["close"],
    includes: ["closed: session <session>"],
  });
  const list = await run(PLAYWRIGHT, ["cli", "list"]);
  const listed = list.code === 0 && /### Browsers|\(no browsers\)/.test(list.out);
  if (!listed) throw new DriveFailure(`playwright cli list failed: exit ${list.code}`);
  if (list.out.includes(`- ${SESSION}:`)) throw new DriveFailure("the session survived close");
  console.log("playwright cli list: the session is gone\n");
}

export default async function drive() {
  const { server, origin } = await serve(build());
  try {
    await driveApp(origin);
  } finally {
    await run(process.execPath, [BIN, "drive", "web", "close", "--session", SESSION]);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(OUT, { recursive: true, force: true });
    try {
      rmdirSync(dirname(OUT));
    } catch {
      // Another session's files are still there.
    }
  }
}
