// Smoke check of this reference fixture, the contract every fixture keeps
// (docs/architecture/reference-fixtures.md, "Smoke contract"): start the app with a hidden window
// and a fresh profile, check it like a user over the Chrome DevTools Protocol (an ephemeral port
// on 127.0.0.1), quit it through the page, check that none of its processes is left, and print
// `smoke ok: <name>` as the last line.
// Node builtins only. Electron's binary is no part of the package install: when it is missing,
// Electron's own installer downloads the locked version and checks it against the checksums the
// locked package ships (needs the network).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const NAME = basename(DIR);
const ELECTRON = join(DIR, "node_modules/electron");
const INSTALL = `pnpm --dir fixtures/reference/${NAME} install --frozen-lockfile --ignore-scripts`;
const DOWNLOAD = `pnpm --dir fixtures/reference/${NAME} exec install-electron`;
const TITLE = "Aletha reference app";
const APP_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 300_000;
const WAIT_MS = 10_000;
const POLL_MS = 100;
const OUTPUT_LINES = 40;

/**
 * The running app `{ child, exited, output, quitting }`, its temp profile, the app timer and the
 * app's processes (PID → command line); app, profile and timer go on every way out.
 */
const run = { app: null, profile: null, timer: null, tracked: new Map() };

function cleanup() {
  clearTimeout(run.timer);
  run.app?.child.kill("SIGKILL");
  if (run.profile !== null) rmSync(run.profile, { recursive: true, force: true });
}

function fail(message) {
  cleanup();
  const output = run.app?.output.trim().split("\n").slice(-OUTPUT_LINES).join("\n") ?? "";
  if (output !== "") console.error(`Electron's output (last ${OUTPUT_LINES} lines):\n${output}`);
  console.error(`smoke failed: ${NAME}: ${message}`);
  process.exit(1);
}

/** The binary's folder: Electron's own `ELECTRON_OVERRIDE_DIST_PATH`, else its `dist/`. */
const distDir = () => process.env.ELECTRON_OVERRIDE_DIST_PATH || join(ELECTRON, "dist");

/** The binary, or null while it is not there (the installer writes `path.txt` and the folder). */
function binaryPath() {
  try {
    const binary = join(distDir(), readFileSync(join(ELECTRON, "path.txt"), "utf8"));
    return existsSync(binary) ? realpathSync(binary) : null;
  } catch {
    return null;
  }
}

/** The binary, downloaded by Electron's installer (`install.js`) first when it is missing. */
function ensureBinary(version) {
  const present = binaryPath();
  if (present !== null) {
    console.log(`binary: Electron ${version} present`);
    return present;
  }
  console.log(`binary: Electron ${version} missing; downloading it with Electron's installer`);
  const result = spawnSync(process.execPath, [join(ELECTRON, "install.js")], {
    cwd: DIR,
    stdio: ["ignore", "inherit", "inherit"],
    timeout: DOWNLOAD_TIMEOUT_MS,
  });
  const binary = result.status === 0 ? binaryPath() : null;
  if (binary === null) {
    fail(`the Electron ${version} binary is missing and its download failed; run \`${DOWNLOAD}\``);
  }
  console.log(`binary: Electron ${version} downloaded`);
  return binary;
}

/** Starts the app; resolves to the DevTools browser endpoint (`ws://127.0.0.1:<port>/…`). */
function launch(binary) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [DIR, "--hidden", "--remote-debugging-port=0", `--user-data-dir=${run.profile}`];
  const child = spawn(binary, args, { cwd: DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  const app = { child, output: "" };
  run.app = app;
  app.exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve(code ?? signal));
  });
  child.once("error", (error) => fail(`Electron did not start: ${error.message}`));
  child.stdout.on("data", (chunk) => (app.output += chunk));
  return new Promise((resolve) => {
    let listening = false;
    child.stderr.on("data", (chunk) => {
      app.output += chunk;
      const endpoint = /DevTools listening on (ws:\/\/\S+)/.exec(app.output)?.[1];
      if (endpoint === undefined || listening) return;
      listening = true;
      resolve(new URL(endpoint));
    });
    void app.exited.then((code) => {
      if (app.quitting) return;
      const when = listening ? "before the smoke quit it" : "before DevTools listened";
      fail(`Electron exited (${code}) ${when}`);
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The JSON at `url`, or null while nothing answers there yet. */
async function fetchJson(url) {
  try {
    const response = await fetch(url);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** The app's page target from `/json/list`, once it is titled TITLE. */
async function pageTarget(origin) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const targets = (await fetchJson(`${origin}/json/list`)) ?? [];
    const page = targets.find((t) => t.type === "page" && t.url.endsWith("/index.html"));
    if (page?.title === TITLE) return page;
    await sleep(POLL_MS);
  }
  return fail(`no page titled "${TITLE}" in ${WAIT_MS / 1000} s`);
}

/** A minimal CDP client on one target: `{ send, events, close }`. */
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("CDP connection failed")), {
      once: true,
    });
  });
  const pending = new Map();
  const events = [];
  const drop = (reason) => {
    for (const { reject } of pending.values()) reject(new Error(reason));
    pending.clear();
  };
  socket.addEventListener("close", () => drop("the CDP connection closed"));
  socket.addEventListener("error", () => drop("the CDP connection failed"));
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.id === undefined) events.push(message);
    else pending.get(message.id)?.resolve(message);
    pending.delete(message.id);
  });
  let next = 0;
  const send = (method, params = {}) => {
    if (socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("the CDP connection is closed"));
    }
    next += 1;
    const id = next;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };
  return { send, events, close: () => socket.close() };
}

/** The value of `expression` in the page, or `{ error }` (a reload destroys the context). */
async function evaluate(cdp, expression) {
  const reply = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  const problem = reply.error?.message ?? reply.result?.exceptionDetails?.exception?.description;
  return problem === undefined ? reply.result.result.value : { error: problem };
}

/** Polls `expression` until it equals `expected`, then prints `ok: <label>`. */
async function expect(cdp, label, expression, expected) {
  const deadline = Date.now() + WAIT_MS;
  let value;
  while (Date.now() < deadline) {
    value = await evaluate(cdp, expression);
    if (value === expected) {
      console.log(`ok: ${label}`);
      return;
    }
    await sleep(POLL_MS);
  }
  fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`);
}

const $ = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const TODOS = `[...document.querySelectorAll("#todos li")].map((li) => li.textContent).join("|")`;
const ALERT = `(${$("#todo-error")}.hidden ? "hidden" : ${$("#todo-error")}.textContent)`;

/** Presses Enter as a user does (a trusted key event; a synthetic one submits no form). */
async function pressEnter(cdp) {
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

async function checkPage(cdp, version) {
  await expect(cdp, `the window shows "${TITLE}"`, `${$("h1")}.textContent`, TITLE);
  await expect(
    cdp,
    `the page shows "Electron ${version}", answered by the main process over IPC`,
    `${$("#version")}.textContent`,
    `Electron ${version}`,
  );
  await expect(
    cdp,
    "no Node in the page; window.app exposes only version()",
    `[typeof require, typeof process, Object.keys(window.app).join()].join()`,
    "undefined,undefined,version",
  );
  await evaluate(cdp, `${$("#counter")}.click()`);
  await expect(
    cdp,
    "one click on the counter shows Count: 1",
    `${$("#counter")}.textContent`,
    "Count: 1",
  );
}

async function checkTodos(cdp) {
  await evaluate(cdp, `${$("#todo-form button")}.click()`);
  await expect(
    cdp,
    'Add with an empty input shows "Enter a todo first" and adds nothing',
    `${ALERT} + "/" + ${TODOS}`,
    "Enter a todo first/",
  );
  await evaluate(cdp, `${$("#new-todo")}.focus()`);
  await cdp.send("Input.insertText", { text: "Buy milk" });
  await pressEnter(cdp);
  await expect(
    cdp,
    'Enter adds "Buy milk" and hides the alert',
    `${ALERT} + "/" + ${TODOS}`,
    "hidden/Buy milk",
  );
}

async function checkDarkModeAndConsole(cdp) {
  await evaluate(cdp, `${$("#dark-mode")}.click(); window.beforeReload = true`);
  const dark = `${$("#dark-mode")}.checked + "/" + document.documentElement.className`;
  await expect(cdp, "Dark mode is checked", dark, "true/dark");
  await cdp.send("Page.reload");
  const reloaded = `typeof window.beforeReload + "/" + document.readyState + "/" + ${dark}`;
  await expect(
    cdp,
    "Dark mode stays checked after a reload",
    reloaded,
    "undefined/complete/true/dark",
  );
  const logged = cdp.events.some(
    (e) =>
      e.method === "Runtime.consoleAPICalled" &&
      e.params.type === "info" &&
      e.params.args[0]?.value === "reference app ready",
  );
  if (!logged) fail('the console shows no "reference app ready"');
  console.log('ok: the console shows "reference app ready"');
}

/** `{ pid, ppid, command }` of every process, from `ps`. */
function processTable() {
  const ps = spawnSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], { encoding: "utf8" });
  if (ps.status !== 0) fail(`ps exited ${ps.status}`);
  return ps.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [pid, ppid, ...command] = line.trim().split(/\s+/);
      return { pid: Number(pid), ppid: Number(ppid), command: command.join(" ") };
    });
}

/**
 * This run's app as PID → command line: its main process, all its descendants, and all with its
 * profile. The command line keeps a PID the system reuses later from counting as the app's.
 */
function appProcesses(root) {
  const table = processTable();
  const mark = basename(run.profile);
  const pids = new Set([root, ...table.filter((p) => p.command.includes(mark)).map((p) => p.pid)]);
  let size;
  do {
    size = pids.size;
    for (const p of table) if (pids.has(p.ppid)) pids.add(p.pid);
  } while (pids.size !== size);
  return new Map(table.filter((p) => pids.has(p.pid)).map((p) => [p.pid, p.command]));
}

/** Closes the window from the page; the app must quit by itself with exit 0. */
async function quit(cdp) {
  run.tracked = appProcesses(run.app.child.pid);
  run.app.quitting = true;
  cdp.send("Runtime.evaluate", { expression: "window.close()" }).catch(() => {});
  const timeout = new Promise((resolve) => setTimeout(resolve, WAIT_MS, "timeout").unref());
  const code = await Promise.race([run.app.exited, timeout]);
  cdp.close();
  if (code !== 0) fail(`after window.close() the app ended with ${code}, expected exit 0`);
  run.app = null;
  console.log("ok: window.close() quit the app with exit 0");
}

/** PIDs of this run's app (tracked before it quit, or carrying its profile) still running. */
function survivors() {
  const mark = basename(run.profile);
  return processTable()
    .filter((p) => run.tracked.get(p.pid) === p.command || p.command.includes(mark))
    .map((p) => p.pid);
}

/** Waits until no process of this run's app is left; kills any that stays, and fails. */
async function checkNothingLeft() {
  const deadline = Date.now() + WAIT_MS;
  let pids = survivors();
  while (pids.length > 0 && Date.now() < deadline) {
    await sleep(POLL_MS);
    pids = survivors();
  }
  if (pids.length === 0) {
    console.log("ok: no process of the app is left");
    return;
  }
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Ended between `ps` and the kill.
    }
  }
  fail(`${pids.length} process(es) of the app still ran ${WAIT_MS / 1000} s after it quit`);
}

async function main() {
  if (!existsSync(join(ELECTRON, "install.js"))) {
    fail(`electron is not installed; run \`${INSTALL}\``);
  }
  const { version } = JSON.parse(readFileSync(join(ELECTRON, "package.json"), "utf8"));
  const binary = ensureBinary(version);
  run.timer = setTimeout(() => fail(`timed out after ${APP_TIMEOUT_MS / 1000} s`), APP_TIMEOUT_MS);
  run.profile = mkdtempSync(join(tmpdir(), `reference-${NAME}-`));
  const endpoint = await launch(binary);
  if (endpoint.hostname !== "127.0.0.1") fail(`DevTools listen on ${endpoint.hostname}`);
  console.log("ok: DevTools listen on 127.0.0.1 at an ephemeral port");
  const cdp = await connect((await pageTarget(`http://${endpoint.host}`)).webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await checkPage(cdp, version);
  await checkTodos(cdp);
  await checkDarkModeAndConsole(cdp);
  await quit(cdp);
  await checkNothingLeft();
  cleanup();
  console.log(`smoke ok: ${NAME}`);
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => fail(`got ${signal}`));
main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
