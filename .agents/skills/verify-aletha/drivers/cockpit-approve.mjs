// Driver of features/cockpit-approve.md: a pull request approved and one sent back in the running
// cockpit, on their evidence alone, in headless Chromium. Contract: ../SKILL.md. GitHub is a stub
// on loopback that keeps the reviews it is sent; nothing is approved anywhere.
import { serve, TOKEN, launchBrowser, shoot, watch } from "../../../../fixtures/cockpit/served.mjs";
import { buildScene, copyMedia, recordedKey } from "../../../../fixtures/cockpit/scene.ts";
import { BIN, DriveFailure, ENV, aletha, git, makeTempDir } from "../scripts/drive.mjs";

export { fixtures } from "./cockpit-serve.mjs";

const MARKER = "<!-- aletha:evidence-review -->";

function expect(holds, message) {
  if (!holds) throw new DriveFailure(message);
}

const said = (label) => console.log(`ok: ${label}`);

/** The way of a reviewer to the evidence view of `name`. */
async function view(page, name) {
  await page.getByRole("link", { name: "Review queue", exact: true }).click();
  await page.getByRole("link", { name }).first().click();
  await page.getByRole("heading", { level: 2, name: "Decide" }).waitFor();
}

async function movedHead(page, { now }, head) {
  const pull = now.pulls.find(({ number }) => number === 11);
  await view(page, "#11 Greet visitors by name");
  pull.headSha = "e".repeat(40);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: `The head moved from ${head.slice(0, 10)} to eeeeeeeeee.` })
    .waitFor();
  await page.getByRole("heading", { level: 1, name: "#11 was not approved" }).waitFor();
  const link = page.getByRole("link", { name: "#11 on GitHub, as it is now" });
  expect(
    (await link.getAttribute("href")) === "https://github.com/acme/widgets/pull/11",
    "no link to the new state",
  );
  console.log(`artifact: screenshot ${await shoot(page, "approve-refused")}`);
  expect(now.sent.length === 0, "a review was sent for a head nobody was shown");
  pull.headSha = head;
  said("a head that moved after it was shown is refused, with a link to the new state");
}

async function approve(page, { now, calls }, head) {
  await view(page, "#11 Greet visitors by name");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Approve #11 on its evidence?" });
  await dialog.getByText("This does not merge.").waitFor();
  console.log(`artifact: screenshot ${await shoot(page, "approve-dialog", false)}`);
  await dialog.getByRole("button", { name: "Approve", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: `GitHub has your review of the head ${head.slice(0, 10)}.` })
    .waitFor();
  console.log(`artifact: screenshot ${await shoot(page, "approve-sent")}`);
  const [review, ...more] = now.sent;
  expect(more.length === 0, `${more.length + 1} reviews were sent`);
  expect(
    review.number === 11 && review.event === "APPROVE" && review.commit_id === head,
    `the review: ${JSON.stringify(review)}`,
  );
  expect(review.body.startsWith(`${MARKER}\n`), `the review starts with ${review.body}`);
  console.log(review.body.replaceAll(head, "<head>").replace(/\b[0-9a-f]{64}\b/, "<sha256>"));
  const writes = calls.filter(({ call }) => !/^(?:GET |POST \/graphql)/.test(call));
  expect(writes.length === 1, `GitHub was written to ${writes.length} times`);
  await page.getByRole("link", { name: "Back to the review queue" }).click();
  await page.getByRole("heading", { level: 1, name: "6 pull requests wait" }).waitFor();
  said("one approval of the head that was shown was sent, and the queue no longer holds it");
}

async function sendBack(page, { now }) {
  await view(page, "#16 <script>");
  await page.getByRole("button", { name: "Request changes" }).click();
  const dialog = page.getByRole("dialog", { name: "Request changes on #16?" });
  const note = "Don't greet with markup; use the visitor's name.";
  await dialog.getByLabel("What has to change, in one sentence").fill(note);
  console.log(`artifact: screenshot ${await shoot(page, "approve-request", false)}`);
  await dialog.getByRole("button", { name: "Request changes" }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "GitHub has your review of the head" })
    .waitFor();
  const review = now.sent[1];
  expect(
    review.number === 16 && review.event === "REQUEST_CHANGES" && review.body.includes(note),
    `the review: ${JSON.stringify(review)}`,
  );
  const line = await page.locator("pre code").innerText();
  expect(
    line ===
      `aletha correct add --class unclassified --source 'https://github.com/acme/widgets/pull/16' --note 'Don'\\''t greet with markup; use the visitor'\\''s name.'`,
    `the correction line is ${line}`,
  );
  said("a request for changes carries the sentence, and the page offers the correction line");
}

export default async function drive() {
  const dir = makeTempDir();
  const heads = buildScene({ dir, env: ENV, keyOf: recordedKey(aletha) });
  git(["checkout", "-q", "--detach", heads[11]], dir);
  copyMedia(dir);
  const cockpit = await serve({ bin: BIN, dir, env: ENV });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const { faults, texts } = watch(page, new URL(cockpit.address).origin);
    await page.goto(cockpit.address);
    await movedHead(page, cockpit.stub, heads[11]);
    await approve(page, cockpit.stub, heads[11]);
    await sendBack(page, cockpit.stub);
    // `watch` counts every request that leaves the cockpit: no diff was opened on the way.
    expect(faults.length === 0, faults.join("; "));
    expect(!texts.join("\n").includes("@@"), "a page holds a diff");
    expect(![...texts, cockpit.printed()].join("\n").includes(TOKEN), "the token leaked");
    expect(!cockpit.stub.calls.some(({ call }) => /merge|\/files/.test(call)), "a call too many");
    said("no diff was opened, nothing was merged and the token is on no page\n");
  } finally {
    await browser.close();
    await cockpit.stop();
  }
}
