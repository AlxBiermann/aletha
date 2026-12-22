// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const INSTALL = "run pnpm install --frozen-lockfile";
const BUILD = "run pnpm run build";

/** What `vite build` reads; `public` and the `.env` files are Vite's defaults and may be absent. */
const BUILD_INPUTS = [
  "index.html",
  "src",
  "public",
  "vite.config.js",
  "package.json",
  "pnpm-lock.yaml",
  ".env",
  ".env.local",
  ".env.production",
  ".env.production.local",
];

/** The first path at or below `path` (relative to `root`) modified after `time`, or undefined. */
function newerThan(root, path, time) {
  const stat = statSync(join(root, path), { throwIfNoEntry: false });
  if (stat === undefined) return undefined;
  if (stat.mtimeMs > time) return path;
  if (!stat.isDirectory()) return undefined;
  for (const name of readdirSync(join(root, path))) {
    const newer = newerThan(root, join(path, name), time);
    if (newer !== undefined) return newer;
  }
  return undefined;
}

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  // pnpm leaves a copy of the lockfile it installed from here.
  const installed = join(ctx.root, "node_modules/.pnpm/lock.yaml");
  if (!existsSync(installed) || !existsSync(join(ctx.root, "node_modules/vite"))) {
    ctx.fail(`dependencies are not installed; ${INSTALL}`);
  }
  if (!readFileSync(installed).equals(readFileSync(join(ctx.root, "pnpm-lock.yaml")))) {
    ctx.fail(`node_modules was not installed from the current pnpm-lock.yaml; ${INSTALL}`);
  }
  const page = statSync(join(ctx.root, "dist/index.html"), { throwIfNoEntry: false });
  if (page === undefined) ctx.fail(`the app is not built (no dist/index.html); ${BUILD}`);
  for (const input of BUILD_INPUTS) {
    const newer = newerThan(ctx.root, input, page.mtimeMs);
    if (newer !== undefined) ctx.fail(`the build in dist is older than ${newer}; ${BUILD}`);
  }
}

/**
 * Serves the build through the runner (`ctx.start`, which owns the process) on a free loopback port
 * and resolves to its URL and the `stop()` of what it started.
 */
export async function launch(ctx) {
  const server = await ctx.start(
    "pnpm",
    ["run", "preview", "--host", "127.0.0.1", "--port", "0"],
    { ready: /Local:\s+(http:\/\/\S+)/ },
  );
  return { url: server.match[1], stop: server.stop };
}

/** `web(label, args, expect)`: one `aletha drive web` call in the run's browser session. */
export function browser(ctx) {
  return (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
}

const ROUNDS = 20;

/**
 * Snapshots until React has rendered the page after an `open` or `reload`, whose `load` event can
 * come first; then asserts `expect` on a new snapshot and resolves to it.
 */
export async function rendered(web, label, expect) {
  for (let round = 1; round <= ROUNDS; round += 1) {
    const { out } = await web(`wait for the page, round ${round}`, ["snapshot"]);
    if (out.includes('heading "Aletha reference app"')) break;
  }
  return web(label, ["snapshot"], expect);
}
