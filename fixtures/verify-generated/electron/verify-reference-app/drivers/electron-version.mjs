import { readFileSync } from "node:fs";
import { join } from "node:path";
import { attach, texts } from "../app.mjs";

const ROUNDS = 10;

export default async function drive(ctx, app) {
  const manifest = join(ctx.root, "node_modules/electron/package.json");
  const expected = `Electron ${JSON.parse(readFileSync(manifest, "utf8")).version}`;
  const web = await attach(ctx, app);
  /** The main process answers after the page loaded: snapshots until the line has a text. */
  const showsVersion = async (label) => {
    let line = "";
    for (let round = 0; round < ROUNDS && line === ""; round += 1) {
      const { out } = await web("read the version line", ["snapshot"]);
      line = texts(ctx, out, "paragraph")[0] ?? "";
    }
    if (line !== expected) ctx.fail(`${label}: expected "${expected}", got "${line}"`);
  };

  await showsVersion("the window shows the Electron version");
  await web("the title stands above it", ["snapshot"], {
    includes: ['heading "Aletha reference app"', expected],
  });
  await web("keep a picture of the version", ["screenshot", "--name", "electron-version"]);
  await web("count one", ["click", "role=button[name=/^Count: /]"]);
  await web("the count is 1", ["snapshot"], { includes: ['button "Count: 1"'] });
  await web("load the page again", ["reload"]);
  await web("the page is a new one", ["snapshot"], { includes: ['button "Count: 0"'] });
  await showsVersion("the version is there again after the reload");
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}
