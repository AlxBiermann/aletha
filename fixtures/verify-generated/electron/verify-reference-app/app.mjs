// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and
// calls its exports with the runner's ctx. Node builtins only, nothing from Aletha. The drivers
// import `attach` and `texts` from here.
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

const INSTALL = "run pnpm install --frozen-lockfile";

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  const electron = join(ctx.root, "node_modules/electron");
  if (!existsSync(electron)) {
    ctx.fail(`dependencies are not installed; ${INSTALL}`);
  }
  // pnpm keeps a copy of the lockfile it installed from.
  const installed = join(ctx.root, "node_modules/.pnpm/lock.yaml");
  if (
    !existsSync(installed) ||
    readFileSync(installed, "utf8") !== readFileSync(join(ctx.root, "pnpm-lock.yaml"), "utf8")
  ) {
    ctx.fail(`the installed dependencies are not those of pnpm-lock.yaml; ${INSTALL}`);
  }
  const pathFile = join(electron, "path.txt");
  if (
    !existsSync(pathFile) ||
    !existsSync(join(electron, "dist", readFileSync(pathFile, "utf8")))
  ) {
    ctx.fail("Electron's binary is not installed; run pnpm exec install-electron");
  }
  const onPath = (name) =>
    (process.env.PATH ?? "").split(delimiter).some((folder) => existsSync(join(folder, name)));
  if (process.platform === "linux" && !onPath("xvfb-run")) {
    ctx.fail("xvfb-run is not on the path; install the package xvfb");
  }
}

/**
 * Starts the app through the runner with a hidden window, an empty profile and a DevTools port the
 * system picks. `url` is that DevTools endpoint: a driver attaches to it and never opens it.
 */
export async function launch(ctx) {
  const profile = await ctx.tempDir();
  const start = [
    "pnpm",
    "run",
    "start",
    "--hidden",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
  ];
  const [command, ...args] = process.platform === "linux" ? ["xvfb-run", "-a", ...start] : start;
  const electron = await ctx.start(command, args, {
    ready: /^DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//,
  });
  return { url: `http://127.0.0.1:${electron.match[1]}`, stop: electron.stop };
}

/**
 * Attaches the run's session to the app and resolves to `web(label, args, expect)`, which runs
 * `aletha drive web <args>` in that session.
 */
export async function attach(ctx, app) {
  const web = (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
  await web("attach to the app", ["attach", app.url]);
  return web;
}

const LINE = /^( *)- ('?)([a-z-]+)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*\2(?::(?: (.*))?)?$/;

/** The text of each `role` element in the snapshot `out`, in order; `""` where it has none. */
export function texts(ctx, out, role) {
  const rows = [];
  for (const line of out.trimEnd().split("\n")) {
    if (/^ *- \/[a-z-]+: /.test(line)) continue; // a property, such as a link's `/url`
    const element = LINE.exec(line);
    if (!element) return ctx.fail(`cannot read the snapshot line: ${line}`);
    const [, { length: depth }, , name, text = ""] = element;
    for (const row of rows) {
      row.open &&= depth > row.depth;
      if (row.open && text) row.texts.push(text);
    }
    if (name === role) rows.push({ depth, open: true, texts: text ? [text] : [] });
  }
  return rows.map((row) => row.texts.join(" "));
}
