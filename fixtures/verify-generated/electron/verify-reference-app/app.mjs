// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Whether a command of that name is in one of the folders of the path. */
function onPath(name) {
  return (process.env.PATH ?? "").split(delimiter).some((folder) => existsSync(join(folder, name)));
}

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  const electron = join(ctx.root, "node_modules/electron");
  if (!existsSync(electron)) {
    ctx.fail(
      "dependencies are not installed; run pnpm install --frozen-lockfile --ignore-scripts, then pnpm exec install-electron",
    );
  }
  const pathFile = join(electron, "path.txt");
  if (
    !existsSync(pathFile) ||
    !existsSync(join(electron, "dist", readFileSync(pathFile, "utf8")))
  ) {
    ctx.fail("Electron's binary is not installed; run pnpm exec install-electron");
  }
  if (process.platform === "linux" && !onPath("xvfb-run")) {
    ctx.fail("xvfb-run is not on the path; install the package xvfb");
  }
}

/**
 * Starts the app through the runner (`ctx.start`, which owns the process) and resolves to its URL
 * and the `stop()` of what it started. The URL is the app's DevTools endpoint, which the drivers
 * attach to; the window is not shown (`--hidden`, read by `main.js`), and the profile is a temp
 * folder of the run.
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
  // Electron needs a display on Linux, and the run's environment holds none.
  const [command, ...args] = process.platform === "linux" ? ["xvfb-run", "-a", ...start] : start;
  const electron = await ctx.start(command, args, {
    ready: /^DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//,
  });
  return { url: `http://127.0.0.1:${electron.match[1]}`, stop: electron.stop };
}
