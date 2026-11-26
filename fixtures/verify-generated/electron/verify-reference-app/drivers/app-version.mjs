// Driver of the feature app-version: attaches to the running app and reads the Electron version that
// the main process answers over IPC and the page shows.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export default async function drive(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  // The version the lockfile installed: the main process answers `process.versions.electron`.
  const pkg = join(ctx.root, "node_modules/electron/package.json");
  const { version } = JSON.parse(readFileSync(pkg, "utf8"));
  const shown = `paragraph [ref=`;

  await web("attach to the app", ["attach", app.url]);
  const page = await web("the window shows the installed Electron version", ["snapshot"], {
    includes: ['heading "Aletha reference app"', `Electron ${version}`],
  });
  if (!new RegExp(`^\\s*- ${escape(shown)}\\w+\\]: Electron ${escape(version)}$`, "m").test(page.out)) {
    ctx.fail(`no paragraph reads exactly "Electron ${version}"`);
  }
  await web("the page finished asking the main process", ["console", "info"], {
    includes: ["reference app ready"],
  });

  await web("load the page again", ["reload"], { includes: ["ok: reload"] });
  await web("the page asks again and shows the version after the reload", ["snapshot"], {
    includes: [`Electron ${version}`],
  });
  await web("capture the window", ["screenshot", "--name", "app-version"], {
    includes: ["artifact: screenshot"],
  });
  await web("nothing was logged as an error", ["console", "error"], { includes: ["Errors: 0"] });
}

/** `text` as a literal part of a regular expression. */
function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
