// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and
// calls its exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** What `pnpm run build` reads: a build older than one of these is stale. */
const BUILD_INPUTS = ["index.html", "vite.config.js", "package.json", "pnpm-lock.yaml", "src"];

/** The files under `path`, or `path` itself when it is a file; none when it does not exist. */
function filesOf(path) {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  if (!existsSync(join(ctx.root, "node_modules/vite/package.json"))) {
    ctx.fail("dependencies are not installed; run pnpm install --frozen-lockfile");
  }
  const built = join(ctx.root, "dist/index.html");
  if (!existsSync(built)) {
    ctx.fail("the app is not built (no dist/index.html); run pnpm run build");
  }
  const builtAt = statSync(built).mtimeMs;
  const newer = BUILD_INPUTS.flatMap((input) => filesOf(join(ctx.root, input))).find(
    (file) => statSync(file).mtimeMs > builtAt,
  );
  if (newer !== undefined) {
    ctx.fail(`the build in dist/ is older than ${relative(ctx.root, newer)}; run pnpm run build`);
  }
}

/**
 * Starts the built app through the runner (`ctx.start`, which owns the process) on a port the
 * system picks, and resolves to the address the server printed and the `stop()` of what it
 * started.
 */
export async function launch(ctx) {
  const server = await ctx.start(
    "pnpm",
    ["run", "preview", "--host", "127.0.0.1", "--port", "0", "--strictPort"],
    { ready: /Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/ },
  );
  return { url: server.match[1], stop: server.stop };
}
