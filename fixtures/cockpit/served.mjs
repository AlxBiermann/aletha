// Runs the real `aletha cockpit serve` for the drives, against the GitHub stub of `live.ts` on a
// loopback port, and opens its pages in headless Chromium. The token is a dummy; everything the
// server prints or answers is kept, so that a drive can look for it there.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { DriveFailure } from "../../.agents/skills/verify-aletha/scripts/drive.mjs";
import { liveGithub } from "./live.ts";

const ROOT = resolve(import.meta.dirname, "../..");
/** Where the drives leave their screenshots, repo-relative: git ignores it, evidence registers it. */
const SHOTS = ".aletha/.cache/drive/cockpit";
export const TOKEN = "dummy-token-4b7e19-for-the-local-stub";
/** How long the server may take to print its address or to end, before a drive gives up on it. */
const SERVER_WAIT_MS = 30_000;

/** The schemes and widths every page is looked at in; 320 pixels is the width of WCAG 1.4.10. */
export const VIEWS = ["light", "dark"].flatMap((colorScheme) =>
  [1280, 320].map((width) => ({ name: `${colorScheme}-${width}`, colorScheme, width })),
);

/** The stub on a free loopback port; `calls` are the requests it got, `now` its state. */
async function startStub(dir) {
  const { now, answer } = liveGithub(dir);
  const calls = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const path = decodeURIComponent(request.url);
      calls.push({ call: `${request.method} ${path}`, auth: request.headers.authorization });
      const given = answer(request.method, path, body);
      if (given === null) return request.socket.destroy();
      response.writeHead(given.status, { "content-type": "application/json" });
      return response.end(given.raw ?? JSON.stringify(given.json));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const stop = () => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  };
  return { url: `http://127.0.0.1:${server.address().port}`, now, calls, stop };
}

/**
 * Starts `bin cockpit serve` in `dir`. `address` is what it printed, `printed()` all of its output;
 * `interrupt()` sends the Ctrl-C of a terminal and gives the exit code.
 */
export async function serve({ bin, dir, env, args = [] }) {
  const stub = await startStub(dir);
  const call = ["cockpit", "serve", "--api-url", stub.url, ...args];
  const child = spawn(process.execPath, [bin, ...call], {
    cwd: dir,
    env: { ...env, GITHUB_TOKEN: TOKEN },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  const ended = new Promise((done) => child.on("close", (code, signal) => done(code ?? signal)));
  const address = await new Promise((done, fail) => {
    const read = (chunk) => {
      out += chunk;
      const [, found] = /^cockpit: (http:\S+)$/m.exec(out) ?? [];
      if (found !== undefined) done(found);
    };
    child.stdout.setEncoding("utf8").on("data", read);
    child.stderr.setEncoding("utf8").on("data", read);
    void ended.then((code) => fail(new Error(`cockpit serve ended with ${code}: ${out}`)));
    AbortSignal.timeout(SERVER_WAIT_MS).addEventListener("abort", () => {
      if (/^cockpit: http/m.test(out)) return;
      child.kill("SIGKILL");
      fail(new Error(`cockpit serve printed no address: ${out}`));
    });
  });
  const interrupt = () => {
    // Twice, as under `npx`: the terminal signals the whole group, and npm passes its own on.
    child.kill("SIGINT");
    child.kill("SIGINT");
    return ended;
  };
  const stop = async () => {
    child.kill("SIGKILL");
    await ended;
    await stub.stop();
  };
  return { address, stub, printed: () => out, interrupt, stop, pid: child.pid };
}

/** What a page of the cockpit may not do: a console message, a dialog, a request elsewhere. */
export function watch(page, origin) {
  const faults = [];
  const texts = [];
  page.on("console", (message) => faults.push(`console: ${message.text()}`));
  page.on("pageerror", (error) => faults.push(`error: ${error.message}`));
  page.on("dialog", (dialog) => {
    faults.push(`dialog: ${dialog.message()}`);
    return dialog.dismiss();
  });
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(`${origin}/`) && !url.startsWith("data:")) faults.push(`request: ${url}`);
  });
  page.on("response", async (response) => {
    const type = response.headers()["content-type"] ?? "";
    if (type.startsWith("text/")) texts.push(await response.text().catch(() => ""));
  });
  return { faults, texts };
}

/**
 * Saves the page as `<name>.png`, or what its window shows; its repo-relative path. A page wider
 * than its window throws.
 */
export async function shoot(page, name, fullPage = true) {
  const { width } = page.viewportSize();
  const wide = await page.evaluate(() => globalThis.document.documentElement.scrollWidth);
  if (wide > width)
    throw new DriveFailure(`${name}: the page is ${wide} pixels wide, not ${width}`);
  mkdirSync(join(ROOT, SHOTS), { recursive: true });
  const path = `${SHOTS}/${name}.png`;
  await page.screenshot({ path: join(ROOT, path), fullPage });
  return path;
}

export const launchBrowser = () => chromium.launch();
