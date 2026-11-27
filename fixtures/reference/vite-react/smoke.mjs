// Smoke check of this reference fixture, the contract every fixture keeps
// (docs/architecture/reference-fixtures.md, "Smoke contract"): build, start the app on 127.0.0.1
// at a free port, check that `/` serves the app's HTML, stop everything it started, and print
// `smoke ok: <name>` as the last line. Node builtins only, so it runs before anything but the
// fixture's own install.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const NAME = basename(DIR);
const VITE = join(DIR, "node_modules/vite/bin/vite.js");
const TITLE = "Aletha reference app";
const TIMEOUT_MS = 60_000;
const POLL_MS = 250;

/** Processes this run started; each is stopped on every way out. */
const children = new Set();

function stopChildren() {
  for (const child of children) child.kill("SIGTERM");
}

function fail(message) {
  stopChildren();
  console.error(`smoke failed: ${NAME}: ${message}`);
  process.exit(1);
}

/** Starts `node <args>` in the fixture; resolves to its exit code once it ends. */
function start(args) {
  const child = spawn(process.execPath, args, {
    cwd: DIR,
    stdio: ["ignore", "inherit", "inherit"],
  });
  children.add(child);
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      children.delete(child);
      resolve(code ?? signal);
    });
  });
  return { child, exited };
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

/** The body of `url`, or null while nothing answers there yet. */
async function fetchText(url) {
  try {
    const response = await fetch(url);
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

/** Polls `/` until it serves the app's HTML; fails when the server ends first. */
async function waitForApp(url, exited) {
  let ended = false;
  void exited.then(() => (ended = true));
  for (;;) {
    const html = await fetchText(url);
    if (html?.includes(TITLE)) return;
    if (ended) fail(`the preview server ended before ${url} served "${TITLE}"`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function main() {
  if (!existsSync(VITE)) {
    fail(
      `vite is not installed; run \`pnpm --dir fixtures/reference/${NAME} install --frozen-lockfile --ignore-scripts\``,
    );
  }
  const build = await start([VITE, "build"]).exited;
  if (build !== 0) fail(`vite build exited ${build}`);
  const port = await freePort();
  const preview = start([
    VITE,
    "preview",
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--strictPort",
  ]);
  await waitForApp(`http://127.0.0.1:${port}/`, preview.exited);
  preview.child.kill("SIGTERM");
  await preview.exited;
  console.log(`smoke ok: ${NAME}`);
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => fail(`got ${signal}`));
setTimeout(() => fail(`timed out after ${TIMEOUT_MS / 1000} s`), TIMEOUT_MS).unref();
main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
