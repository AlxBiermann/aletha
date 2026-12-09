// Smoke check of this reference fixture, the contract every fixture keeps
// (docs/architecture/reference-fixtures.md, "Smoke contract"): build, serve the app on 127.0.0.1
// at a free port, check that `/` serves the app's HTML, stop everything it started, and print
// `smoke ok: <name>` as the last line. Angular has no preview server, so this process serves the
// built `dist/browser/` folder itself. Node builtins only, so it runs before anything but the
// fixture's own install.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const NAME = basename(DIR);
const BUILD = join(DIR, "node_modules/@angular/build");
const NG = join(DIR, "node_modules/@angular/cli/bin/ng.js");
const BROWSER = join(DIR, "dist/browser");
const TITLE = "Aletha reference app";
const TIMEOUT_MS = 60_000;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
};

/** Processes and servers this run started; each is stopped on every way out. */
const children = new Set();
const servers = new Set();

function stopAll() {
  for (const child of children) child.kill("SIGTERM");
  for (const server of servers) server.close();
}

function fail(message) {
  stopAll();
  console.error(`smoke failed: ${NAME}: ${message}`);
  process.exit(1);
}

/** Runs `ng <args>` in the fixture, analytics off; resolves to its exit code once it ends. */
function ng(args) {
  const child = spawn(process.execPath, [NG, ...args], {
    cwd: DIR,
    env: { ...process.env, NG_CLI_ANALYTICS: "false" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  children.add(child);
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      children.delete(child);
      resolve(code ?? signal);
    });
  });
}

/** Answers GET with the file of the build the path names, `/` with `index.html`, else 404. */
async function answer(request, response) {
  try {
    const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    const file = join(BROWSER, path === "/" ? "index.html" : path);
    if (!file.startsWith(BROWSER + sep)) throw new Error("outside the build");
    const body = await readFile(file);
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
}

/** Serves the build on 127.0.0.1 at a free port; resolves to `{ server, origin }`. */
function serve() {
  const server = createServer((request, response) => void answer(request, response));
  servers.add(server);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function main() {
  if (!existsSync(BUILD)) {
    fail(
      `@angular/build is not installed; run \`pnpm --dir fixtures/reference/${NAME} install --frozen-lockfile --ignore-scripts\``,
    );
  }
  const build = await ng(["build"]);
  if (build !== 0) fail(`ng build exited ${build}`);
  if (!existsSync(join(BROWSER, "index.html"))) fail("ng build wrote no dist/browser/index.html");
  const { server, origin } = await serve();
  const response = await fetch(`${origin}/`);
  const html = await response.text();
  if (!response.ok || !html.includes(TITLE)) {
    fail(`${origin}/ answered ${response.status} without "${TITLE}"`);
  }
  servers.delete(server);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  console.log(`smoke ok: ${NAME}`);
}

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => fail(`got ${signal}`));
setTimeout(() => fail(`timed out after ${TIMEOUT_MS / 1000} s`), TIMEOUT_MS).unref();
main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
