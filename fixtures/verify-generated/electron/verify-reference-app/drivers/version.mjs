// Drives the version line: the page asks the main process over IPC and shows its answer.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });

  // The Electron the app runs on: the version of the installed package.
  const manifest = join(ctx.root, "node_modules/electron/package.json");
  const { version } = JSON.parse(readFileSync(manifest, "utf8"));

  await web("attach to the app", ["attach", app.url]);
  await web("the page shows the main process's answer", ["snapshot"], {
    includes: [`: Electron ${version}`],
  });
  await web("the page went on after the answer", ["console", "info"], {
    includes: ["reference app ready"],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
  await web("keep the page as a picture", ["screenshot", "--name", "version"]);
}
