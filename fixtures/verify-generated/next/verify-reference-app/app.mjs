// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** `distDir` of next.config.mjs. */
const DIST = "dist";
/** What `next build` reads: the routes and components, the config, the manifest and the lockfile. */
const BUILD_INPUTS = ["app", "next.config.mjs", "package.json", "pnpm-lock.yaml"];
const INSTALL = "pnpm install --frozen-lockfile";
const BUILD = "NEXT_TELEMETRY_DISABLED=1 pnpm run build";

/** The newest modification time of `path` and of every file and folder below it. */
function newest(path) {
  const stat = statSync(path);
  let time = stat.mtimeMs;
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path)) time = Math.max(time, newest(join(path, entry)));
  }
  return time;
}

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  if (!existsSync(join(ctx.root, "node_modules/next/package.json"))) {
    ctx.fail(`dependencies are not installed; run ${INSTALL}`);
  }
  const buildId = join(ctx.root, DIST, "BUILD_ID");
  if (!existsSync(buildId)) {
    ctx.fail(`the app is not built (${DIST}/BUILD_ID is missing); run ${BUILD}`);
  }
  const built = statSync(buildId).mtimeMs;
  for (const input of BUILD_INPUTS) {
    const path = join(ctx.root, input);
    if (existsSync(path) && newest(path) > built) {
      ctx.fail(`the build is older than ${input}; run ${BUILD}`);
    }
  }
}

/**
 * Starts the built app with `next start` on 127.0.0.1 at a port the system chooses and resolves
 * to the address it printed and the `stop()` of the server.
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
