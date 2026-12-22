// Driver of features/cockpit-review.md: `aletha cockpit review` in a clone with open pull requests
// (fixtures/cockpit/scene.ts), the pages opened in headless Chromium. Contract: ../SKILL.md. The
// proofs' change keys are the ones the real `aletha evidence run` records. Offline.
import { join } from "node:path";
import { lookAt } from "../../../../fixtures/cockpit/browser.mjs";
import {
  SCENE_DAY,
  buildScene,
  copyMedia,
  recordedKey,
} from "../../../../fixtures/cockpit/scene.ts";
import { DriveFailure, ENV, aletha, expectExact, git, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = [
  "cockpit/browser.mjs",
  "cockpit/gate.json",
  "cockpit/media",
  "cockpit/policy.json",
  "cockpit/scene.ts",
];

function expect(holds, message) {
  if (!holds) throw new DriveFailure(message);
}

/** Looks at a page of `dir` in every view; fails on any fault and prints the screenshots. */
async function see(dir, name, label, look) {
  const { faults, shots } = await lookAt(join(dir, "pages", `${name}.html`), name, look);
  expect(faults.length === 0, faults.join("; "));
  console.log(`## ${label}`);
  for (const shot of shots) console.log(`artifact: screenshot ${shot}`);
  console.log("ok\n");
}

const headings = (page) => page.locator("h2").allInnerTexts();

export default async function drive() {
  const dir = makeTempDir();
  const heads = buildScene({ dir, env: ENV, keyOf: recordedKey(aletha) });
  // The reviewer has the head of #11 checked out, with the media its proof wrote.
  git(["checkout", "-q", "--detach", heads[11]], dir);
  copyMedia(dir);
  const pages = ["queue", ...[14, 11, 13, 16, 17, 19, 12].map((number) => `pull-${number}`)];
  expectExact({
    label: "the queue and one evidence view per waiting pull request are written",
    args: ["cockpit", "review", "--on", SCENE_DAY, "--out", "pages"],
    cwd: dir,
    exit: 0,
    out: `${pages.map((name) => `page: pages/${name}.html\n`).join("")}to compare every head with its evidence: git fetch origin main pull/17/head pull/18/head\n`,
  });

  await see(dir, "queue", "the queue: its order, and the way to a view", async (page) => {
    const items = await page.locator("ol h3").allInnerTexts();
    const numbers = items.map((text) => /^#(\d+)/.exec(text)?.[1]);
    expect(numbers.join() === "14,11,13,16,17,19,12", `the queue shows ${numbers}`);
    await page.getByRole("link", { name: "#11 Greet visitors by name" }).click();
    await page.getByRole("heading", { level: 1, name: "#11 Greet visitors by name" }).waitFor();
  });

  await see(
    dir,
    "pull-11",
    "#11, judged without its diff: criteria, proofs, a video that plays, a screenshot, the offer",
    async (page) => {
      expect((await headings(page))[0] === "Decide", "the decision does not stand first");
      await page.getByRole("link", { name: "Approve it on GitHub" }).waitFor();
      const media = await page.evaluate(async () => {
        const video = globalThis.document.querySelector("video");
        const quiet = video.paused && !video.autoplay && video.controls;
        await new Promise((resolve, reject) => {
          if (video.readyState >= 1) resolve();
          video.addEventListener("loadedmetadata", resolve);
          video.addEventListener("error", () => reject(new Error("the video does not load")));
        });
        return {
          quiet,
          width: video.videoWidth,
          image: globalThis.document.querySelector("img").naturalWidth,
        };
      });
      expect(
        media.quiet && media.width === 320 && media.image === 320,
        `media: ${JSON.stringify(media)}`,
      );
      const early = page.getByText("line 1\n", { exact: false }).first();
      expect(!(await early.isVisible()), "the start of the transcript is not folded");
      await page.getByText("42 earlier lines of the P1 transcript").click();
      expect(await early.isVisible(), "the start of the transcript does not unfold");
    },
  );

  await see(dir, "pull-12", "#12: what is missing stands first, no offer", async (page) => {
    const [first] = await headings(page);
    expect(first === "Missing for a judgement on the evidence", `the page starts with ${first}`);
    expect((await page.getByText("Approve it on GitHub").count()) === 0, "it offers an approval");
    const missing = await page.locator("section[aria-labelledby=missing] li").allInnerTexts();
    expect(missing.length === 3, `missing: ${missing.join("; ")}`);
  });

  await see(
    dir,
    "pull-16",
    "#16: markup, a script link and terminal codes stay text",
    async (page) => {
      const counts = await page.evaluate(() => ({
        // The page's own mark-up has none of these; a pull request's text must not add one.
        added: globalThis.document.querySelectorAll("script, img, iframe, form").length,
        links: [...globalThis.document.links].filter(
          ({ protocol }) => !/^(?:https|file):$/.test(protocol),
        ).length,
        heading: globalThis.document.querySelector("h1").innerText,
      }));
      expect(counts.added === 0 && counts.links === 0, JSON.stringify(counts));
      expect(counts.heading.startsWith("#16 <script>alert(1)</script>"), counts.heading);
    },
  );
}
