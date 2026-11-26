// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** What `pnpm build` (vite build) reads: a change to any of them makes dist/ out of date. */
const BUILD_INPUTS = ["src", "index.html", "vite.config.js", "package.json", "pnpm-lock.yaml"];

/** The newest modification time of a file, or of any file below a folder. */
function newestMtime(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(path)) {
    newest = Math.max(newest, newestMtime(join(path, entry)));
  }
  return newest;
}

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  if (!existsSync(join(ctx.root, "node_modules/vite/bin/vite.js"))) {
    ctx.fail("dependencies are not installed (node_modules/vite is missing); run pnpm install --frozen-lockfile");
  }
  const built = join(ctx.root, "dist/index.html");
  if (!existsSync(built)) {
    ctx.fail("the app is not built (dist/index.html is missing); run pnpm build");
  }
  const builtAt = statSync(built).mtimeMs;
  for (const input of BUILD_INPUTS) {
    const path = join(ctx.root, input);
    if (existsSync(path) && newestMtime(path) > builtAt) {
      ctx.fail(`the build in dist/ is older than ${input}; run pnpm build`);
    }
  }
}

/**
 * Starts the built app with Vite's preview server on 127.0.0.1 at a port the system picks, and
 * resolves to the address the server printed and the `stop()` of the runner.
 */
export async function launch(ctx) {
  const server = await ctx.start("pnpm", ["preview", "--host", "127.0.0.1", "--port", "0", "--strictPort"], {
    cwd: ctx.root,
    ready: /Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/,
    timeout: 30,
  });
  return { url: server.match[1], stop: server.stop };
}
