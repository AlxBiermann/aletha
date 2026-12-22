// Driver of features/cockpit-page.md: `aletha cockpit page` over a small history, the file opened
// in headless Chromium in both colour schemes and at 320 pixels. Contract: ../SKILL.md. Offline;
// commit dates and the judged day are fixed.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { lookAt } from "../../../../fixtures/cockpit/browser.mjs";
import {
  DriveFailure,
  OWNER_MARKER,
  aletha,
  commitAt,
  expectExact,
  expectRun,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

export const fixtures = ["cockpit/browser.mjs"];

const DAY = "2026-12-21";

/** Twenty merged changes, the smallest sample a share is judged from; every fourth has evidence. */
function history(dir) {
  initRepo(dir, [OWNER_MARKER, "overview.html"]);
  commitAt(dir, "start", "2026-12-01T10:00:00Z", { "a.txt": "a\n" });
  for (let number = 1; number <= 20; number += 1) {
    const folder = `.aletha/evidence/${number}`;
    if (number % 4 === 0) mkdirSync(join(dir, folder), { recursive: true });
    const run = {
      id: "P1",
      claim: "it works",
      command: "true",
      expectExit: 0,
      exitCode: 0,
      transcript: `${folder}/P1.txt`,
      sourceHash: "b".repeat(64),
    };
    const evidence = {
      [`${folder}/evidence.json`]: JSON.stringify({ schema: 1, issue: number, runs: [run] }),
      [`${folder}/P1.txt`]: "$ true\n",
    };
    const files = { [`${number}.txt`]: "x\n", ...(number % 4 === 0 ? evidence : {}) };
    commitAt(dir, `change (#${number})`, "2026-12-10T10:00:00Z", files);
  }
}

/** What `aletha level` prints per criterion: its text, status and measured value. */
function printedCriteria(dir) {
  const { code, out } = aletha(["level", "--until", DAY], dir);
  if (code !== 0) throw new DriveFailure(`level: ${out}`);
  return [...out.matchAll(/^ {2}\[([^\]]+)\] (.+?): (.+)$/gm)].map(([, status, text, value]) => [
    text,
    status,
    value,
  ]);
}

const cellsOf = (page) =>
  page
    .locator("section[aria-labelledby=levels] tbody tr")
    .evaluateAll((rows) => rows.map((row) => [...row.cells].map((cell) => cell.innerText.trim())));

export default async function drive() {
  const dir = makeTempDir();
  history(dir);
  const args = ["cockpit", "page", "--on", DAY, "--out", "overview.html"];
  expectExact({
    label: "the overview is written as one file",
    args,
    cwd: dir,
    exit: 0,
    out: "page: overview.html\n",
  });
  const criteria = printedCriteria(dir);
  const grounds = {};
  const { faults, shots } = await lookAt(
    join(dir, "overview.html"),
    "overview",
    async (page, view) => {
      const shown = await cellsOf(page);
      if (JSON.stringify(shown) !== JSON.stringify(criteria)) {
        throw new DriveFailure(
          `the page's criteria differ from aletha level: ${JSON.stringify(shown)}`,
        );
      }
      grounds[view] = await page.evaluate(
        () => globalThis.getComputedStyle(globalThis.document.body).backgroundColor,
      );
      await page.keyboard.press("Tab");
      const skip = await page.evaluate(() => {
        const { top } = globalThis.document.activeElement.getBoundingClientRect();
        return { text: globalThis.document.activeElement.textContent, seen: top >= 0 };
      });
      if (skip.text !== "Skip to content" || !skip.seen) {
        throw new DriveFailure(`the first stop of the keyboard is ${JSON.stringify(skip)}`);
      }
      const day = page.getByRole("rowheader", { name: DAY });
      await page.getByText("Evidence share by day").click();
      if ((await day.count()) !== 1) throw new DriveFailure("the table of a line does not open");
    },
  );
  if (faults.length > 0) throw new DriveFailure(faults.join("; "));
  if (grounds.light === grounds.dark) throw new DriveFailure("light and dark look the same");
  console.log(
    `in Chromium, light, dark and 320 pixels wide: the ${criteria.length} criteria as aletha level prints them, no console message, no request, no page wider than its window; the keyboard starts at the skip link and a line's table opens`,
  );
  for (const shot of shots) console.log(`artifact: screenshot ${shot}`);
  console.log("ok\n");
  expectRun({
    label: "an unknown ref is refused",
    args: [...args, "--ref", "nowhere"],
    cwd: dir,
    exit: 1,
    includes: ['unknown ref "nowhere"'],
  });
}
