// Opens written cockpit pages in headless Chromium for the drives and says what a reader would
// notice: the pages come from files, so anything they ask the network for is a fault.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const ROOT = resolve(import.meta.dirname, "../..");
/** Where the drives leave their screenshots, repo-relative: git ignores it, evidence registers it. */
const SHOTS = ".aletha/.cache/drive/cockpit";

/** Each page is looked at in both colour schemes and at the narrow width of WCAG 1.4.10. */
const VIEWS = [
  { name: "light", colorScheme: "light", width: 1280 },
  { name: "dark", colorScheme: "dark", width: 1280 },
  { name: "narrow", colorScheme: "light", width: 320 },
];

/** What a page may not do: a console message, a dialog, a request that leaves the file. */
function watch(page) {
  const faults = [];
  page.on("console", (message) => faults.push(`console: ${message.text()}`));
  page.on("pageerror", (error) => faults.push(`error: ${error.message}`));
  page.on("dialog", (dialog) => {
    faults.push(`dialog: ${dialog.message()}`);
    return dialog.dismiss();
  });
  page.on("request", (request) => {
    if (!/^(?:file|data):/.test(request.url())) faults.push(`request: ${request.url()}`);
  });
  return faults;
}

/**
 * Opens `file` in every view, saves a screenshot of each as `<name>-<view>.png` and calls `look`
 * with the page and the view. Returns the faults of all views, a page wider than its window among
 * them, and the repo-relative screenshots.
 */
export async function lookAt(file, name, look) {
  mkdirSync(join(ROOT, SHOTS), { recursive: true });
  const browser = await chromium.launch();
  const faults = [];
  const shots = [];
  try {
    for (const { name: view, colorScheme, width } of VIEWS) {
      const viewport = { width, height: 900 };
      const context = await browser.newContext({ colorScheme, viewport });
      const page = await context.newPage();
      const seen = watch(page);
      await page.goto(pathToFileURL(file).href);
      const wide = await page.evaluate(() => globalThis.document.documentElement.scrollWidth);
      if (wide > width) seen.push(`the page is ${wide} pixels wide`);
      const path = `${SHOTS}/${name}-${view}.png`;
      await page.screenshot({ path: join(ROOT, path), fullPage: true });
      shots.push(path);
      await look(page, view);
      faults.push(...seen.map((fault) => `${name} ${view}: ${fault}`));
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return { faults, shots };
}
