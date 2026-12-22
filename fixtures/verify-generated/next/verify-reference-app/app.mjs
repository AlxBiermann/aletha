// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const INSTALL = "pnpm install --frozen-lockfile";
const BUILD = "NEXT_TELEMETRY_DISABLED=1 pnpm run build";

/** What `next build` reads in this repository; a name that does not exist is skipped. */
const BUILD_INPUTS = [
  "app",
  "public",
  "next.config.mjs",
  "jsconfig.json",
  ".env",
  ".env.local",
  ".env.production",
  ".env.production.local",
  "package.json",
  "pnpm-lock.yaml",
];

/**
 * The first path at or below `path` changed after `time` (ms), or null. Folders count too: a
 * removed or renamed file shows only in the time of its folder.
 */
function changedAfter(path, time) {
  const stat = statSync(path);
  if (stat.mtimeMs > time) return path;
  if (!stat.isDirectory()) return null;
  for (const name of readdirSync(path)) {
    const changed = changedAfter(join(path, name), time);
    if (changed !== null) return changed;
  }
  return null;
}

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  const path = (name) => join(ctx.root, name);

  // pnpm keeps a copy of the lockfile it installed from.
  const installed = path("node_modules/.pnpm/lock.yaml");
  if (!existsSync(installed) || !existsSync(path("node_modules/next/package.json"))) {
    ctx.fail(`the dependencies are not installed; run ${INSTALL}`);
  }
  if (!readFileSync(installed).equals(readFileSync(path("pnpm-lock.yaml")))) {
    ctx.fail(`node_modules was not installed from the current pnpm-lock.yaml; run ${INSTALL}`);
  }

  const buildId = path("dist/BUILD_ID");
  if (!existsSync(buildId)) ctx.fail(`the app is not built (no dist/BUILD_ID); run ${BUILD}`);
  const built = statSync(buildId).mtimeMs;
  for (const name of BUILD_INPUTS) {
    if (!existsSync(path(name))) continue;
    const changed = changedAfter(path(name), built);
    if (changed !== null) {
      ctx.fail(`the build in dist/ is older than ${changed.slice(ctx.root.length + 1)}; run ${BUILD}`);
    }
  }
}

/**
 * Starts the app through the runner (`ctx.start`, which owns the process) and resolves to its URL
 * and the `stop()` of what it started.
 */
export async function launch(ctx) {
  const server = await ctx.start("pnpm", ["run", "start", "-H", "127.0.0.1", "-p", "0"], {
    env: { NEXT_TELEMETRY_DISABLED: "1" },
    ready: /Ready in \d+/,
  });
  // The address is printed on a line of its own, before the ready line.
  const local = /Local:\s+(http:\/\/\S+)/.exec(server.output);
  if (local === null) ctx.fail("next start printed no Local address before its ready line");
  return { url: local[1], stop: server.stop };
}

/**
 * The browser of this run: `web(label, args, expect)` runs `aletha drive web <args>` in the run's
 * session and resolves to `{ code, out }`; `expect` is `{ exit, includes, excludes }`.
 */
export function browser(ctx) {
  return (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
}
