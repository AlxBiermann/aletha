// Driver of features/cockpit-serve.md: the real `aletha cockpit serve` in a clone with open pull
// requests, opened in headless Chromium, attacked from another port and ended with Ctrl-C.
// Contract: ../SKILL.md. GitHub is a stub on loopback; the token is a dummy.
import { createServer, get } from "node:http";
import { TOKEN, launchBrowser, serve, shoot, watch } from "../../../../fixtures/cockpit/served.mjs";
import { buildScene, copyMedia, recordedKey } from "../../../../fixtures/cockpit/scene.ts";
import { BIN, DriveFailure, ENV, aletha, git, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = [
  "cockpit/gate.json",
  "cockpit/live.ts",
  "cockpit/media",
  "cockpit/policy.json",
  "cockpit/scene.ts",
  "cockpit/served.mjs",
];

function expect(holds, message) {
  if (!holds) throw new DriveFailure(message);
}

const said = (label) => console.log(`ok: ${label}`);

/** Sends one GET with exactly `headers`; its status. */
function statusOf(url, headers) {
  return new Promise((resolve, reject) => {
    get(url, { headers }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject);
  });
}

/** Another program's page on another port of this machine, which knows the session's path. */
async function attacker(cockpit) {
  const pages = {
    "/frame": `<iframe src="${cockpit}/queue"></iframe>`,
    "/form": `<form method="post" action="${cockpit}/fetch"><input name="what" value="open"><button>go</button></form>`,
  };
  const server = createServer((request, response) => {
    response.writeHead(200, {
      "content-type": "text/html",
      "set-cookie": "aletha_cockpit=planted; Path=/",
    });
    response.end(pages[request.url] ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const stop = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { url: `http://127.0.0.1:${server.address().port}`, stop };
}

async function pages(page, stub) {
  await page
    .getByRole("heading", { level: 1, name: "7 pull requests wait for a person" })
    .waitFor();
  console.log(`artifact: screenshot ${await shoot(page, "serve-queue")}`);
  await page.getByRole("link", { name: "#11 Greet visitors by name" }).click();
  await page.getByRole("heading", { level: 2, name: "Decide" }).waitFor();
  const video = await page.evaluate(async () => {
    const element = globalThis.document.querySelector("video");
    if (element.readyState < 1) {
      await new Promise((resolve, reject) => {
        element.addEventListener("loadedmetadata", resolve);
        element.addEventListener("error", () => reject(new Error("the video does not load")));
      });
    }
    element.currentTime = element.duration / 2;
    await new Promise((resolve) => element.addEventListener("seeked", resolve));
    return { width: element.videoWidth, at: element.currentTime, src: element.src };
  });
  expect(video.width === 320 && video.at > 0, `the video: ${JSON.stringify(video)}`);
  expect(/\/media\/11-[0-9a-f]{40}\/0$/.test(video.src), `a media address: ${video.src}`);
  said("the queue leads to an evidence view whose video loads and seeks, addressed by index");
  await page.getByRole("link", { name: "Overview" }).click();
  await page.getByRole("heading", { level: 2, name: "Levels", exact: true }).waitFor();
  console.log(`artifact: screenshot ${await shoot(page, "serve-overview")}`);
  expect(stub.calls.length === 0, "a page asked GitHub");
  said("the overview is served too, and no page asked GitHub");
}

async function fetchAgain(page, stub) {
  stub.now.pulls.find(({ number }) => number === 13).title = "Renamed since";
  await page.getByRole("link", { name: "Review queue", exact: true }).click();
  await page.getByRole("button", { name: "Fetch the open pull requests again" }).click();
  await page.getByRole("status").filter({ hasText: "fetched 9 open pull requests" }).waitFor();
  expect(
    stub.calls.length > 0 && stub.calls.every(({ auth }) => auth === `Bearer ${TOKEN}`),
    "GitHub was not asked with the token",
  );
  await page.getByRole("link", { name: "Back to the review queue" }).click();
  await page.getByRole("link", { name: "#13 Renamed since" }).waitFor();
  said("the button fetches again and the queue shows what changed");
}

async function strangers({ browser, cockpit, session, stub }) {
  const { origin, pathname } = new URL(cockpit.address);
  const port = new URL(origin).port;
  expect((await statusOf(cockpit.address, {})) === 403, "the key opened a second session");
  expect((await statusOf(`${session}/queue`, {})) === 403, "a page came without the cookie");
  const foreign = { host: `evil.example:${port}` };
  expect((await statusOf(`${origin}${pathname}`, foreign)) === 421, "a foreign Host was answered");
  said("a second use of the key, a missing cookie and a foreign Host are refused");

  const other = await attacker(session);
  try {
    const page = await browser.newPage();
    const before = stub.calls.length;
    await page.goto(`${other.url}/form`);
    const answer = page.waitForResponse((response) => response.url().endsWith("/fetch"));
    await page.getByRole("button", { name: "go" }).click();
    expect((await answer).status() === 403, "a form of another port was accepted");
    expect(stub.calls.length === before, "a form of another port reached GitHub");
    await page.goto(`${other.url}/frame`);
    const framed = await page.frames()[1]?.content();
    expect(!framed?.includes("wait for a person"), "another port framed the queue");
    said("a page of another port on this machine can neither send a form nor frame the cockpit");
    await page.close();
  } finally {
    await other.stop();
  }
}

export default async function drive() {
  const dir = makeTempDir();
  const heads = buildScene({ dir, env: ENV, keyOf: recordedKey(aletha) });
  git(["checkout", "-q", "--detach", heads[11]], dir);
  copyMedia(dir);
  const cockpit = await serve({ bin: BIN, dir, env: ENV });
  const browser = await launchBrowser();
  try {
    console.log("$ GITHUB_TOKEN=<dummy> aletha cockpit serve --api-url <stub>");
    const { origin } = new URL(cockpit.address);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const { faults, texts } = watch(page, origin);
    await page.goto(cockpit.address);
    const session = page.url().replace(/\/queue$/, "");
    expect(/^\/[\w-]{43}$/.test(new URL(session).pathname), `the pages are at ${session}`);
    await pages(page, cockpit.stub);
    await fetchAgain(page, cockpit.stub);
    // In the reviewer's own browser context: its cookie is there to be misused.
    await strangers({ browser: context, cockpit, session, stub: cockpit.stub });
    expect(faults.length === 0, faults.join("; "));
    const everything = [...texts, cockpit.printed()].join("\n");
    expect(texts.length > 4 && !everything.includes(TOKEN), "the token is in a page or a line");
    said("no page and no line holds the token, and no page did what it must not");

    const code = await cockpit.interrupt();
    expect(code === 0, `Ctrl-C ended it with ${code}`);
    expect(cockpit.printed().endsWith("cockpit: ended\n"), cockpit.printed());
    const gone = await statusOf(`${session}/queue`, {}).catch(({ code: why }) => why);
    expect(gone === "ECONNREFUSED", `the port still answers: ${gone}`);
    said("Ctrl-C ends it with exit 0 and the port is closed\n");
  } finally {
    await browser.close();
    await cockpit.stop();
  }
}
