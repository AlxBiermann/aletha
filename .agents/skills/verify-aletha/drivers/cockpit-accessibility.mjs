// Driver of features/cockpit-accessibility.md: every page and dialog of the running cockpit checked
// by axe-core in both colour schemes at 1280 and 320 pixels, and the way from the queue to an
// approval by keyboard alone. Contract: ../SKILL.md. `--plant contrast` puts one unreadable
// heading into each page, to show that the check finds it. GitHub is a stub on loopback.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { VIEWS, launchBrowser, serve, shoot, watch } from "../../../../fixtures/cockpit/served.mjs";
import { buildScene, copyMedia, recordedKey } from "../../../../fixtures/cockpit/scene.ts";
import { BIN, DriveFailure, ENV, aletha, git, makeTempDir } from "../scripts/drive.mjs";

export { fixtures } from "./cockpit-serve.mjs";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
/** More stops than the way to an approval has; a focus that never gets there is a fault. */
const STOPS_MAX = 40;

function expect(holds, message) {
  if (!holds) throw new DriveFailure(message);
}

/** What the arguments after the feature's name plant into every page. */
function planted() {
  const [option, what, ...more] = process.argv.slice(3);
  if (option === undefined) return null;
  expect(
    option === "--plant" && what === "contrast" && more.length === 0,
    `only --plant contrast is known, not ${process.argv.slice(3).join(" ")}`,
  );
  return what;
}

/** Runs axe over the page as it is; one line per violation. The page's policy admits no script of
 * its own, and `evaluate` needs none. */
async function violations(page, axe, plant) {
  if (plant !== null) {
    await page.evaluate(() => {
      globalThis.document.querySelector("main h2").style.color = "#dddddd";
    });
  }
  await page.evaluate(axe);
  const { violations: found, passes } = await page.evaluate(
    (tags) => globalThis.axe.run(globalThis.document, { runOnly: { type: "tag", values: tags } }),
    TAGS,
  );
  expect(passes.length > 5, `axe judged only ${passes.length} rules`);
  return found.map(({ id, help, nodes }) => {
    const where = nodes.map(({ target }) => target.join(" ")).slice(0, 3);
    return `${id}: ${help} (${where.join("; ")})`;
  });
}

/** The states a reviewer can be in, each from the evidence view or the queue of `session`. */
const PLACES = [
  { name: "queue", path: "/queue" },
  { name: "overview", path: "/overview" },
  { name: "evidence view", path: "/pull/11" },
  { name: "evidence view without an offer", path: "/pull/12" },
  { name: "approve dialog", path: "/pull/11", button: "Approve" },
  { name: "request dialog", path: "/pull/11", button: "Request changes" },
  { name: "refusal", path: "/pull/18" },
];

async function everyPage(context, session, axe, plant) {
  const found = [];
  for (const { name: view, colorScheme, width } of VIEWS) {
    const page = await context.newPage();
    const { faults } = watch(page, new URL(session).origin);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    for (const { name, path, button } of PLACES) {
      await page.goto(`${session}${path}`);
      if (button !== undefined) {
        await page.getByRole("button", { name: button, exact: true }).click();
        await page.getByRole("dialog").waitFor();
      }
      const lines = await violations(page, axe, plant);
      found.push(...lines.map((line) => `${name}, ${view}: ${line}`));
      const shot = `a11y-${name.replaceAll(" ", "-")}-${view}`;
      console.log(`artifact: screenshot ${await shoot(page, shot, button === undefined)}`);
    }
    // A refused page is a 404, which the browser logs; anything else is a fault.
    const others = faults.filter((fault) => !fault.includes("status of 404"));
    expect(others.length === 0, others.join("; "));
    await page.close();
  }
  return found;
}

/** The contrast of two `rgb(…)` colours as WCAG 2.1 defines it; 0 for one that lets others through. */
function contrast(...colours) {
  const [light, dark] = colours
    .map((colour) => {
      const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(colour)?.slice(1).map(Number);
      const [r, g, b] = (parts ?? [Number.NaN, 0, 0]).map((part) => {
        const c = part / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    })
    .sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05) || 0;
}

/** WCAG 1.4.11: what shows the focus stands out from what is next to it. */
const FOCUS_CONTRAST = 3;

/** The element that has the focus: its name as text, and how its outline is drawn. */
const focused = (page) =>
  page.evaluate(() => {
    const { document, getComputedStyle } = globalThis;
    const element = document.activeElement;
    const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(element);
    // The outline stands outside the element, so on what is behind its parent.
    let around = element.parentElement;
    while (around !== null && getComputedStyle(around).backgroundColor === "rgba(0, 0, 0, 0)") {
      around = around.parentElement;
    }
    const box = element.getBoundingClientRect();
    return {
      tag: element.localName,
      name: (element.getAttribute("aria-label") ?? element.textContent).replace(/\s+/g, " ").trim(),
      outlined: outlineStyle !== "none" && Number.parseFloat(outlineWidth) >= 2,
      colours: [outlineColor, getComputedStyle(around ?? element).backgroundColor],
      onScreen: box.bottom > 0 && box.top < globalThis.innerHeight,
      inDialog: element.closest("dialog") !== null,
    };
  });

/** Presses `key` until the focus is on the `tag` named `name`; fails on a stop without a visible focus. */
async function tabTo(page, tag, name, key = "Tab") {
  const stops = [];
  for (let i = 0; i < STOPS_MAX; i += 1) {
    await page.keyboard.press(key);
    const stop = await focused(page);
    stops.push(`${stop.tag} "${stop.name.slice(0, 40)}"`);
    expect(
      stop.outlined && contrast(...stop.colours) >= FOCUS_CONTRAST,
      `no visible focus on ${stops.at(-1)}: ${stop.colours.join(" on ")}`,
    );
    expect(stop.onScreen, `the focus is off the screen on ${stops.at(-1)}`);
    if (stop.tag === tag && stop.name === name) return stops;
  }
  throw new DriveFailure(`${key} never reached ${tag} "${name}": ${stops.join(", ")}`);
}

/** The way from the queue into the dialog of #11 and, with `send`, to its approval. */
async function byKeyboard(context, session, { now }, { colorScheme, send }) {
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${session}/queue`);
  const [first] = await tabTo(page, "a", "Skip to content");
  expect(first === 'a "Skip to content"', `the first stop is ${first}`);
  await tabTo(page, "a", "#11 Greet visitors by name");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { level: 2, name: "Decide" }).waitFor();
  await tabTo(page, "button", "Approve");
  await page.keyboard.press("Enter");
  let stop = await focused(page);
  expect(
    stop.inDialog && stop.tag === "h3" && stop.name === "Approve #11 on its evidence?",
    `the focus went to ${JSON.stringify(stop)}`,
  );
  await page.keyboard.press("Escape");
  stop = await focused(page);
  expect(
    !stop.inDialog && stop.tag === "button" && stop.name === "Approve",
    `the focus came back to ${JSON.stringify(stop)}`,
  );
  expect(now.sent.length === 0, "leaving the dialog sent a review");
  console.log("ok: the focus moves into the dialog, and Escape brings it back to its button");
  await page.keyboard.press("Enter");
  await tabTo(page, "button", "Cancel");
  await page.keyboard.press("Tab");
  stop = await focused(page);
  expect(stop.tag === "body" || stop.inDialog, `Tab left the dialog for ${JSON.stringify(stop)}`);
  await tabTo(page, "button", "Approve");
  expect((await focused(page)).inDialog, "Tab left the dialog");
  if (!send) {
    console.log(`ok: the same way as far as the approval, in the ${colorScheme} scheme`);
    return page.close();
  }
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { level: 1, name: "#11 is approved" }).waitFor();
  const told = await page.evaluate(() => {
    const { activeElement: element, title } = globalThis.document;
    return { role: element.getAttribute("role"), text: element.innerText, title };
  });
  expect(
    told.role === "status" &&
      told.text.startsWith("Done. GitHub has your review of the head") &&
      told.title.startsWith("#11 is approved"),
    `the result is told as ${JSON.stringify(told)}`,
  );
  expect(now.sent.length === 1 && now.sent[0].event === "APPROVE", "no approval was sent");
  console.log(
    "ok: from the queue to an approval by keyboard, every stop with a visible focus, the result announced",
  );
  return page.close();
}

export default async function drive() {
  const plant = planted();
  const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  const dir = makeTempDir();
  const heads = buildScene({ dir, env: ENV, keyOf: recordedKey(aletha) });
  git(["checkout", "-q", "--detach", heads[11]], dir);
  copyMedia(dir);
  const cockpit = await serve({ bin: BIN, dir, env: ENV });
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(cockpit.address);
    const session = page.url().replace(/\/queue$/, "");
    await page.close();
    const found = await everyPage(context, session, axe, plant);
    expect(found.length === 0, `axe found ${found.length} violations:\n${found.join("\n")}`);
    console.log(
      `ok: axe finds nothing of ${TAGS.join(", ")} in ${PLACES.length} states, each in ${VIEWS.length} views`,
    );
    await byKeyboard(context, session, cockpit.stub, { colorScheme: "dark", send: false });
    await byKeyboard(context, session, cockpit.stub, { colorScheme: "light", send: true });
  } finally {
    await browser.close();
    await cockpit.stop();
  }
}
