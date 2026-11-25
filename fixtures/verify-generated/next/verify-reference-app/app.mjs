// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const INSTALL = "pnpm install --frozen-lockfile --ignore-scripts";
/** Every Next.js process gets the variable, the build a person runs included. */
const BUILD = "NEXT_TELEMETRY_DISABLED=1 pnpm run build";
/** `next build` writes this file anew each time (`distDir: "dist"` in next.config.mjs). */
const BUILD_ID = "dist/BUILD_ID";
/** What the build is made from. */
const SOURCES = ["app", "next.config.mjs", "package.json", "pnpm-lock.yaml"];

/**
 * The newest modification time of `path` and of everything below it: a removed or renamed file
 * shows in the time of its folder.
 */
function newest(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(stat.mtimeMs, ...readdirSync(path).map((name) => newest(join(path, name))));
}

/**
 * Read-only: checks that what the app needs is there and names the fix for the first thing
 * missing (`ctx.fail` does not return).
 */
export function doctor(ctx) {
  if (!existsSync(join(ctx.root, "node_modules/next/package.json"))) {
    ctx.fail(`dependencies are not installed; run ${INSTALL} in the app's root`);
  }
  const buildId = join(ctx.root, BUILD_ID);
  if (!existsSync(buildId)) {
    ctx.fail(`the app is not built (no ${BUILD_ID}); run ${BUILD} in the app's root`);
  }
  const built = statSync(buildId).mtimeMs;
  const changed = SOURCES.filter((source) => newest(join(ctx.root, source)) > built);
  if (changed.length > 0) {
    ctx.fail(`the build is older than ${changed.join(", ")}; run ${BUILD} in the app's root again`);
  }
}

/**
 * Starts the built app with the package's own start script on a port the system chooses and
 * resolves to the address the server printed and the `stop()` of what it started.
 */
export async function launch(ctx) {
  const server = await ctx.start("pnpm", ["run", "start", "-H", "127.0.0.1", "-p", "0"], {
    env: { NEXT_TELEMETRY_DISABLED: "1" },
    ready: /Ready in \d+/,
  });
  const local = /Local:\s+(http:\/\/\S+)/.exec(server.output);
  if (local === null) ctx.fail("next start printed no Local address before its ready line");
  return { url: local[1], stop: server.stop };
}
