// Driver of features/reference-next.md: `trellis drive web` against the production server of the
// reference fixture fixtures/reference/next/ (docs/architecture.md, "Reference fixtures"). Needs
// the fixture's own install; builds the fixture in place (dist/, git-ignored), starts `next start`
// on 127.0.0.1 at a free port, and checks that neither Next.js process opened a connection beyond
// the loopback interface and that the server is gone afterwards.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { BIN, DriveFailure, ENV, FIXTURES, ROOT, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = ["reference/next/package.json", "reference/next/pnpm-lock.yaml"];

const APP = join(FIXTURES, "reference/next");
const APP_PATH = "fixtures/reference/next";
const NEXT = join(APP, "node_modules/next/dist/bin/next");
const INSTALL = `pnpm --dir ${APP_PATH} install --frozen-lockfile --ignore-scripts`;
const TITLE = "Trellis reference app";
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 10_000;
/** A session of this run only; printed as `<session>`. */
const SESSION = `reference-next-${process.pid}`;
/** Where `trellis drive web` keeps the session's files by default. */
const OUT = join(ROOT, ".trellis/.cache/drive", SESSION);
const PLAYWRIGHT = join(ROOT, "node_modules/.bin/playwright");
/** The CLI's environment: no fake Playwright and no Playwright test hooks from the caller. */
const DRIVE_ENV = Object.fromEntries(
  Object.entries(ENV).filter(
    ([key]) => !/^(TRELLIS_PLAYWRIGHT$|PWTEST_|PLAYWRIGHT_CLI_SESSION$)/.test(key),
  ),
);
/**
 * Preloaded into every Next.js process (and the workers it forks or starts, through NODE_OPTIONS):
 * appends each socket connect, `dns.lookup` and `fetch` that does not target the loopback
 * interface to the file in TRELLIS_VERIFY_NETLOG. Sees Node's network APIs only, not native code.
 */
const RECORDER = `const fs = require("node:fs");
const net = require("node:net");
const dns = require("node:dns");
const LOCAL = new Set([undefined, null, "", "localhost", "127.0.0.1", "::1"]);
const record = (what) => fs.appendFileSync(process.env.TRELLIS_VERIFY_NETLOG, what + "\\n");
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

/**
 * The environment of the Next.js processes: telemetry off (https://nextjs.org/telemetry), the
 * recorder preloaded, no colour (the build's route list is read as text), and without `CI`, so
 * Next.js behaves as on a developer's machine.
 */
function nextEnv({ preload, log }) {
  const env = {
    ...ENV,
    NEXT_TELEMETRY_DISABLED: "1",
    NO_COLOR: "1",
    NODE_OPTIONS: `--require ${JSON.stringify(preload)}`,
    TRELLIS_VERIFY_NETLOG: log,
  };
  delete env.CI;
  delete env.FORCE_COLOR;
  return env;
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

/** Builds the fixture with its own Next.js; fails unless `/` is static and the handler dynamic. */
function build(env) {
  if (!existsSync(NEXT)) {
    throw new DriveFailure(`the fixture is not installed: run \`${INSTALL}\` first`);
  }
  console.log("## build the fixture for production");
  console.log("$ next build");
  const result = spawnSync(process.execPath, [NEXT, "build"], {
    cwd: APP,
    encoding: "utf8",
    env,
  });
  console.log(`exit ${result.status}`);
  if (result.status !== 0) {
    throw new DriveFailure(`next build exited ${result.status}:\n${result.stdout}${result.stderr}`);
  }
  if (!existsSync(join(APP, "dist/BUILD_ID"))) throw new DriveFailure("next build wrote no dist/");
  const routes = ["○ /", "ƒ /api/health"];
  const missing = routes.filter(
    (route) => !result.stdout.split("\n").some((l) => l.endsWith(route)),
  );
  if (missing.length > 0) {
    throw new DriveFailure(`next build route list lacks ${missing.join(", ")}:\n${result.stdout}`);
  }
  console.log(`routes: ${routes.join(", ")} (○ prerendered, ƒ rendered on demand)\nok\n`);
}

/** Fails unless the fixture shows git the same changed and untracked files as `before`. */
function checkTree(label, before) {
  console.log(`## ${label}`);
  console.log(`$ git status --porcelain --untracked-files=all -- ${APP_PATH}`);
  const after = fixtureStatus();
  if (after !== before) {
    throw new DriveFailure(`${label}: git status changed:\nbefore:\n${before}after:\n${after}`);
  }
  console.log("unchanged\nok\n");
}

/** Runs PROBE under the recorder; fails unless both of its connections were recorded. */
function checkRecorder({ preload, log }) {
  console.log("## the recorder sees a connection beyond 127.0.0.1 (self-check)");
  console.log("$ node -e '<http.get of http://192.0.2.1/, fetch of http://192.0.2.2/>'");
  spawnSync(process.execPath, ["-e", PROBE], { env: nextEnv({ preload, log }), timeout: 10_000 });
  const recorded = readRecorded(log);
  console.log(`recorded: ${recorded.join(", ")}`);
  const expected = ["connect 192.0.2.1:80", "fetch http://192.0.2.2/"];
  const missing = expected.filter((entry) => !recorded.includes(entry));
  if (missing.length > 0) throw new DriveFailure(`the recorder missed ${missing.join(", ")}`);
  writeFileSync(log, "");
  console.log("ok\n");
}

/** The distinct entries of the recorder's log, sorted. */
function readRecorded(log) {
  return [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean))].sort();
}

/** A port that was free on 127.0.0.1 a moment ago. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** `fetch(url)` as `{ status, type, body }`, or null when nothing answers there within 5 s. */
async function get(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    const body = await response.text();
    return { status: response.status, type: response.headers.get("content-type"), body };
  } catch {
    return null;
  }
}

/** Sends SIGTERM to `child`, SIGKILL after STOP_TIMEOUT_MS; resolves once it has ended. */
async function stopProcess(child, exited) {
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
  await exited;
  clearTimeout(timer);
}

/** Starts `next start` at a free port; resolves to `{ child, exited, origin }` once `/` answers. */
async function startServer(env) {
  const origin = `http://127.0.0.1:${await freePort()}`;
  const port = new URL(origin).port;
  const child = spawn(process.execPath, [NEXT, "start", "-H", "127.0.0.1", "-p", port], {
    cwd: APP,
    env,
  });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (out += chunk));
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline && child.exitCode === null) {
    if ((await get(`${origin}/`))?.body.includes(TITLE)) return { child, exited, origin };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await stopProcess(child, exited);
  throw new DriveFailure(
    `next start did not serve "${TITLE}" at <origin>/:\n${stable(out, origin)}`,
  );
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
 * Runs `trellis drive web <args> --session <session>`, prints the stable transcript and fails
 * unless it exits 0, its output matches every `includes` text or pattern and none of the
 * `excludes` texts. Returns the stable output.
 */
async function step(origin, { label, args, includes = [], excludes = [] }) {
  const argv = ["drive", "web", ...args, "--session", SESSION];
  const { code, out } = await run(process.execPath, [BIN, ...argv]);
  const shown = stable(out.endsWith("\n") || out === "" ? out : `${out}\n`, origin);
  console.log(`## ${label}`);
  const words = argv.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg));
  console.log(stable(`$ trellis ${words.join(" ")}`, origin));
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

/** The route handler, the part only Next.js has: `GET /api/health` answers JSON on the server. */
async function driveHealth(origin) {
  console.log("## the route handler answers on the server");
  console.log("$ GET <origin>/api/health");
  const response = await get(`${origin}/api/health`);
  if (response === null) throw new DriveFailure("GET /api/health: no answer");
  console.log(`${response.status} ${response.type}\n${response.body}`);
  const ok =
    response.status === 200 &&
    response.type?.startsWith("application/json") === true &&
    response.body === '{"ok":true}';
  if (!ok) throw new DriveFailure('GET /api/health: expected 200, JSON, {"ok":true}');
  console.log("ok\n");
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
    includes: [/alert \[ref=e\d+\]: Enter a todo first/],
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

/** The dark-mode checkbox, and the start message in the console. */
async function driveDarkModeAndConsole(origin, snapshot) {
  await step(origin, {
    label: "check Dark mode",
    args: ["click", refOf(snapshot, "checkbox", "Dark mode")],
  });
  await step(origin, {
    label: "Dark mode is checked",
    args: ["snapshot"],
    includes: ['checkbox "Dark mode" [checked]'],
  });
  await step(origin, {
    label: "console lists the start message once, and nothing else (no hydration error)",
    args: ["console"],
    includes: ["Total messages: 1 (Errors: 0, Warnings: 0)", "[INFO] reference app ready"],
  });
}

async function driveApp(origin) {
  await step(origin, {
    label: "open the server-rendered app",
    args: ["open", `${origin}/`],
    includes: ["opened: <origin>/ (session <session>)"],
  });
  const snapshot = await step(origin, {
    label: "snapshot shows the app's heading and controls",
    args: ["snapshot"],
    includes: [
      'heading "Trellis reference app"',
      'button "Count: 0"',
      'textbox "New todo"',
      'button "Add"',
      'checkbox "Dark mode"',
    ],
  });
  await driveCounter(origin, snapshot);
  await driveTodos(origin, snapshot);
  await driveDarkModeAndConsole(origin, snapshot);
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

/** Stops the server; fails unless it ended and its port no longer answers. */
async function stopServer({ child, exited, origin }) {
  console.log("## stop the server");
  await stopProcess(child, exited);
  if ((await get(`${origin}/`)) !== null) throw new DriveFailure("<origin>/ still answers");
  console.log("next start ended; <origin>/ refuses connections\nok\n");
}

/** Fails when a Next.js process recorded a connection beyond the loopback interface. */
function checkNetwork({ log }) {
  console.log("## no connection beyond 127.0.0.1 at build or start");
  const recorded = readRecorded(log);
  console.log(`recorded: ${recorded.length === 0 ? "none" : recorded.join(", ")}`);
  if (recorded.length > 0) throw new DriveFailure(`Next.js went online: ${recorded.join(", ")}`);
  console.log("ok\n");
}

export default async function drive() {
  const recorder = makeRecorder();
  checkRecorder(recorder);
  const env = nextEnv(recorder);
  const before = fixtureStatus();
  build(env);
  checkTree(
    "the build leaves nothing git would see (no tsconfig, next-env.d.ts, AGENTS.md)",
    before,
  );
  const server = await startServer(env);
  try {
    await driveHealth(server.origin);
    await driveApp(server.origin);
    await stopServer(server);
    checkNetwork(recorder);
    checkTree("the whole run leaves nothing git would see", before);
  } finally {
    await run(process.execPath, [BIN, "drive", "web", "close", "--session", SESSION]);
    if (server.child.exitCode === null && server.child.signalCode === null) {
      await stopProcess(server.child, server.exited);
    }
    rmSync(OUT, { recursive: true, force: true });
    try {
      rmdirSync(dirname(OUT));
    } catch {
      // Another session's files are still there.
    }
  }
}
