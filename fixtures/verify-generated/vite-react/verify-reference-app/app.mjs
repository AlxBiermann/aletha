// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** The files `vite build` turns into dist/: a newer one means the build is stale. */
const BUILD_INPUTS = ["src", "index.html", "vite.config.js", "package.json", "pnpm-lock.yaml"];

/** The newest modification time under `path` (a file or a folder), in milliseconds. */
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
  const stale = BUILD_INPUTS.filter((input) => {
    const path = join(ctx.root, input);
    return existsSync(path) && newestMtime(path) > builtAt;
  });
  if (stale.length > 0) {
    ctx.fail(`the build in dist/ is older than ${stale.join(", ")}; run pnpm build`);
  }
}

/**
 * Starts the app through the runner (`ctx.start`, which owns the process) and resolves to its URL
 * and the `stop()` of what it started.
 */
export async function launch(ctx) {
  // `pnpm preview` serves the built dist/ with `vite preview`. Port 0 lets the system pick a free
  // port, which Vite prints. NO_COLOR keeps ANSI colours out of that line: the runner sets CI,
  // and with CI set Vite colours its output even when it is no terminal.
  const server = await ctx.start("pnpm", ["preview", "--host", "127.0.0.1", "--port", "0"], {
    cwd: ctx.root,
    env: { NO_COLOR: "1" },
    ready: /Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/,
    timeout: 30,
  });
  return { url: server.match[1], stop: server.stop };
}
