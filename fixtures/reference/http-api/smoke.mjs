// Smoke check of this reference fixture (docs/architecture/reference-fixtures.md, "Smoke
// contract"): starts the API on a free port with a database of its own, creates a todo, reads it
// back over HTTP and from the file, stops the API, and prints `smoke ok: <name>` as the last line.
// Node builtins only: there is nothing to install or build.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const NAME = basename(DIR);
const TIMEOUT_MS = 60_000;
const READY = /^Aletha reference API listening on (http:\/\/127\.0\.0\.1:\d+)$/;

const data = mkdtempSync(join(tmpdir(), "reference-api-"));
const file = join(data, "todos.db");
let server = null;

function finish(code) {
  server?.kill("SIGKILL");
  rmSync(data, { recursive: true, force: true });
  process.exit(code);
}

function fail(message) {
  console.error(`smoke failed: ${NAME}: ${message}`);
  finish(1);
}

function check(what, got, expected) {
  const [actual, wanted] = [JSON.stringify(got), JSON.stringify(expected)];
  if (actual !== wanted) fail(`${what}: expected ${wanted}, got ${actual}`);
}

/** Starts the API; resolves to its address once it printed the ready line. */
function start() {
  server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server.mjs"], {
    cwd: DIR,
    env: { ...process.env, REFERENCE_DB: file, PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    server.once("exit", (code) => reject(new Error(`the server exited with ${code}`)));
    createInterface({ input: server.stdout }).on("line", (line) => {
      const match = READY.exec(line);
      if (match) resolve(match[1]);
    });
  });
}

/** Ends the API as a user does, with SIGTERM. */
async function stop() {
  const exited = new Promise((resolve) => server.once("exit", resolve));
  server.kill("SIGTERM");
  check("exit code after SIGTERM", await exited, 0);
}

async function main() {
  const url = await start();
  const health = await fetch(`${url}/api/health`);
  check("GET /api/health", [health.status, await health.json()], [200, { ok: true }]);
  const post = (body) => fetch(`${url}/todos`, { method: "POST", body: JSON.stringify(body) });
  const created = await post({ title: "Buy milk" });
  const todo = { id: 3, title: "Buy milk", done: false };
  check("POST /todos", [created.status, await created.json()], [201, todo]);
  check("POST /todos with an empty title", (await post({ title: " " })).status, 422);
  const list = await (await fetch(`${url}/todos`)).json();
  check("GET /todos", [list.length, list.at(-1)], [3, todo]);
  await stop();
  const { openStore } = await import("./store.mjs");
  const store = openStore(file);
  check("the stored todo", store.get(3), todo);
  store.close();
  console.log(`smoke ok: ${NAME}`);
  finish(0);
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => fail(`got ${signal}`));
setTimeout(() => fail(`timed out after ${TIMEOUT_MS / 1000} s`), TIMEOUT_MS).unref();
main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
