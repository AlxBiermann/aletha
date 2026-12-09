// Driver of features/reference-angular.md: `aletha drive web` against a production build of the
// reference fixture fixtures/reference/angular/ (docs/architecture/reference-fixtures.md). Needs
// the fixture's own install; builds with its Angular CLI into a temp dir, checks that the build
// opened no connection beyond the loopback interface and left nothing git sees, and serves the
// build from this process on 127.0.0.1, port 0 (Angular has no preview server).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, sep } from "node:path";
import { BIN, DriveFailure, ENV, FIXTURES, ROOT, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = ["reference/angular/package.json", "reference/angular/pnpm-lock.yaml"];

const APP = join(FIXTURES, "reference/angular");
const APP_PATH = "fixtures/reference/angular";
const BUILD = join(APP, "node_modules/@angular/build");
const NG = join(APP, "node_modules/@angular/cli/bin/ng.js");
const INSTALL = `pnpm --dir ${APP_PATH} install --frozen-lockfile --ignore-scripts`;
/** A session of this run only; printed as `<session>`. */
const SESSION = `reference-angular-${process.pid}`;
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
/**
 * Preloaded into the `ng build` process (and the workers it starts, through NODE_OPTIONS):
 * appends each socket connect, `dns.lookup` and `fetch` that does not target the loopback
 * interface to the file in ALETHA_VERIFY_NETLOG. Sees Node's network APIs only, not native code.
 */
const RECORDER = `const fs = require("node:fs");
const net = require("node:net");
const dns = require("node:dns");
const LOCAL = new Set([undefined, null, "", "localhost", "127.0.0.1", "::1"]);
const record = (what) => fs.appendFileSync(process.env.ALETHA_VERIFY_NETLOG, what + "\\n");
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = typeof first === "object" && first !== null ? first : { port: first, host: args[1] };
  // Only a string path is a local socket file; http passes \`path: null\` for TCP.
  if (typeof options.path !== "string" && !LOCAL.has(options.host)) record("connect " + options.host + ":" + options.port);
  return connect.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = function (host, ...rest) {
  if (!LOCAL.has(host)) record("lookup " + host);
  return lookup.call(this, host, ...rest);
};
const lookupPromise = dns.promises.lookup;
dns.promises.lookup = function (host, ...rest) {
  if (!LOCAL.has(host)) record("lookup " + host);
  return lookupPromise.call(this, host, ...rest);
};
const realFetch = globalThis.fetch;
globalThis.fetch = function (input, init) {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!LOCAL.has(url.hostname.replace(/^\\[|\\]$/g, ""))) record("fetch " + url.href);
  return realFetch.call(this, input, init);
};
`;
/**
 * Reaches for TEST-NET-1 addresses (never routed), `http.get` and `fetch` each to its own, so the
 * self-check fails when the recorder misses either one; then quits.
 */
const PROBE = [
  'const request = require("node:http").get("http://192.0.2.1/");',
  'request.on("error", () => {});',
  'fetch("http://192.0.2.2/", { signal: AbortSignal.timeout(100) }).catch(() => {});',
  "setTimeout(() => process.exit(0), 200);",
].join(" ");

/** The temp files of the network recorder: `{ preload, log }`. */
function makeRecorder() {
  const dir = makeTempDir();
  const preload = join(dir, "record-network.cjs");
  const log = join(dir, "network.log");
  writeFileSync(preload, RECORDER);
  writeFileSync(log, "");
  return { preload, log };
}

/** The environment of `ng`: analytics off, the recorder preloaded, no colour. */
function ngEnv({ preload, log }) {
  const env = {
    ...ENV,
    NG_CLI_ANALYTICS: "false",
    NO_COLOR: "1",
    NODE_OPTIONS: `--require ${JSON.stringify(preload)}`,
    ALETHA_VERIFY_NETLOG: log,
  };
  delete env.FORCE_COLOR;
  return env;
}

/** The distinct entries of the recorder's log, sorted. */
function readRecorded(log) {
  return [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean))].sort();
}

/** Runs PROBE under the recorder; fails unless both of its connections were recorded. */
function checkRecorder(recorder) {
  console.log("## the recorder sees a connection beyond 127.0.0.1 (self-check)");
  console.log("$ node -e '<http.get of http://192.0.2.1/, fetch of http://192.0.2.2/>'");
  spawnSync(process.execPath, ["-e", PROBE], { env: ngEnv(recorder), timeout: 10_000 });
  const recorded = readRecorded(recorder.log);
  console.log(`recorded: ${recorded.join(", ")}`);
  const expected = ["connect 192.0.2.1:80", "fetch http://192.0.2.2/"];
  const missing = expected.filter((entry) => !recorded.includes(entry));
  if (missing.length > 0) throw new DriveFailure(`the recorder missed ${missing.join(", ")}`);
  writeFileSync(recorder.log, "");
  console.log("ok\n");
}

/** `git status` of the fixture: changed and untracked files that git does not ignore. */
function fixtureStatus() {
  const result = spawnSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all", "--ignored=no", "--", APP_PATH],
    { cwd: ROOT, encoding: "utf8", env: ENV },
  );
  if (result.status !== 0) throw new DriveFailure(`git status failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** Builds the fixture with its own Angular CLI into a fresh temp dir; returns the browser folder. */
function build(recorder) {
  if (!existsSync(BUILD)) {
    throw new DriveFailure(`the fixture is not installed: run \`${INSTALL}\` first`);
  }
  const out = join(makeTempDir(), "dist");
  console.log("## build the fixture for production");
  console.log("$ ng build --output-path <temp dir>");
  const result = spawnSync(process.execPath, [NG, "build", "--output-path", out], {
    cwd: APP,
    encoding: "utf8",
    env: ngEnv(recorder),
  });
  console.log(`exit ${result.status}`);
  if (result.status !== 0) {
    throw new DriveFailure(`ng build exited ${result.status}:\n${result.stdout}${result.stderr}`);
  }
  const browser = join(out, "browser");
  if (!existsSync(join(browser, "index.html"))) {
    throw new DriveFailure("ng build wrote no browser/index.html");
  }
  console.log("ok\n");
  return browser;
}

/** Fails when `ng build` recorded a connection beyond the loopback interface. */
function checkNetwork({ log }) {
  console.log("## ng build opened no connection beyond 127.0.0.1");
  const recorded = readRecorded(log);
  console.log(`recorded: ${recorded.length === 0 ? "none" : recorded.join(", ")}`);
  if (recorded.length > 0) throw new DriveFailure(`ng build went online: ${recorded.join(", ")}`);
  console.log("ok\n");
}

/** Fails unless the fixture shows git the same changed and untracked files as `before`. */
function checkTree(before) {
  console.log("## the build leaves nothing git would see (no .angular/cache/)");
  console.log(`$ git status --porcelain --untracked-files=all -- ${APP_PATH}`);
  const after = fixtureStatus();
  if (after !== before) {
    throw new DriveFailure(`git status changed:\nbefore:\n${before}after:\n${after}`);
  }
  console.log("unchanged\nok\n");
}

/** Serves the files of `dir` on 127.0.0.1 at an ephemeral port; resolves to `{ server, origin }`. */
function serve(dir) {
  const server = createServer((request, response) => {
    const path = normalize(new URL(request.url, "http://localhost").pathname);
    const file = join(dir, path === "/" ? "index.html" : path);
    if (!file.startsWith(dir + sep) || !existsSync(file) || !statSync(file).isFile()) {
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
  text
    .replaceAll(origin, "<origin>")
    .replaceAll(origin.replace("http://", ""), "<origin>")
    .replaceAll(SESSION, "<session>");

/**
 * Runs `aletha drive web <args> --session <session>`, prints the stable transcript and fails
 * unless it exits 0, its output matches every `includes` text or pattern and none of the
 * `excludes` texts. Returns the stable output.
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
  const found = (want) => (want instanceof RegExp ? want.test(shown) : shown.includes(want));
  const problems = [
    ...(code === 0 ? [] : [`expected exit 0, got ${code}`]),
    ...includes.filter((want) => !found(want)).map((want) => `missing ${String(want)}`),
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
  const recorder = makeRecorder();
  checkRecorder(recorder);
  const before = fixtureStatus();
  const browser = build(recorder);
  checkNetwork(recorder);
  checkTree(before);
  const { server, origin } = await serve(browser);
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
