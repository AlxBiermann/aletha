// Probe of the browser toolchain (#156): the proofs that Playwright is installed as pinned, that its
// install runs no lifecycle script, and that its own headless Chromium launches and records video.
// Node builtins plus `playwright` from the root install; no network.
//
//   node fixtures/playwright/probe.mjs scripts   no preinstall/install/postinstall script
//   node fixtures/playwright/probe.mjs launch    headless Chromium starts, prints `title: ok`
//   node fixtures/playwright/probe.mjs video     recordVideo writes a WebM, prints `video: webm`
//
// Without a browser, `launch` and `video` exit 1 with one line naming SETUP, not a stack trace.
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SETUP = "pnpm exec playwright install --only-shell --no-remove chromium";
const LIFECYCLE = ["preinstall", "install", "postinstall"];
// Every WebM file starts with the EBML header id.
const EBML = "1a45dfa3";

/** A failure the probe explains in one line; anything else ends with Node's stack trace. */
class ProbeError extends Error {}

/** The installed `<name>/package.json` as `require` resolves it from `from`, and its lifecycle scripts. */
function lifecycleScripts(name, from) {
  const file = createRequire(from).resolve(`${name}/package.json`);
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  const found = LIFECYCLE.filter((script) => pkg.scripts?.[script] !== undefined);
  return { label: `${name}@${pkg.version}`, file, found };
}

function scripts() {
  const playwright = lifecycleScripts("playwright", import.meta.url);
  const core = lifecycleScripts("playwright-core", playwright.file);
  for (const { label, found } of [playwright, core]) {
    console.log(
      `${label}: ${found.length === 0 ? "no lifecycle script" : `declares ${found.join(", ")}`}`,
    );
  }
  return playwright.found.length + core.found.length === 0 ? 0 : 1;
}

/** Playwright's error for a missing browser build, as one line naming the setup command. */
function missingBrowser(error) {
  const message = error instanceof Error ? error.message : String(error);
  const line = /Executable doesn't exist at \S+/.exec(message);
  if (line === null) return error;
  return new ProbeError(
    `probe: no Playwright browser: ${line[0]}; install it once per machine: ${SETUP}`,
  );
}

/** Runs `use(browser)` with Playwright's own headless Chromium (no `channel`), then closes it. */
async function withBrowser(use) {
  const { chromium } = await import("playwright");
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    throw missingBrowser(error);
  }
  try {
    return await use(browser);
  } finally {
    await browser.close();
  }
}

async function launch() {
  const title = await withBrowser(async (browser) => {
    const page = await browser.newPage();
    await page.setContent("<title>ok</title>");
    return page.title();
  });
  console.log(`title: ${title}`);
  return title === "ok" ? 0 : 1;
}

/** Records a short page into `dir`; returns the video file once the context has written it. */
async function recordPage(browser, dir) {
  const context = await browser.newContext({
    recordVideo: { dir, size: { width: 320, height: 240 } },
  });
  const page = await context.newPage();
  await page.setContent("<title>video</title><body style='background:#36c'>video</body>");
  await page.waitForTimeout(500);
  const recording = page.video();
  await context.close();
  return recording.path();
}

function firstBytesHex(file, count) {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(count);
    const read = readSync(fd, buffer, 0, count, 0);
    return buffer.subarray(0, read).toString("hex");
  } finally {
    closeSync(fd);
  }
}

async function video() {
  const dir = mkdtempSync(join(tmpdir(), "trellis-playwright-probe-"));
  try {
    const head = firstBytesHex(await withBrowser((browser) => recordPage(browser, dir)), 4);
    if (head !== EBML) {
      throw new ProbeError(
        `probe: the recorded video starts with ${head || "nothing"}, not ${EBML}`,
      );
    }
    console.log("video: webm");
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const COMMANDS = { scripts, launch, video };
const name = process.argv[2] ?? "";
if (!Object.hasOwn(COMMANDS, name) || process.argv.length !== 3) {
  console.error(`usage: node fixtures/playwright/probe.mjs <${Object.keys(COMMANDS).join("|")}>`);
  process.exit(2);
}
try {
  process.exitCode = await COMMANDS[name]();
} catch (error) {
  if (!(error instanceof ProbeError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
