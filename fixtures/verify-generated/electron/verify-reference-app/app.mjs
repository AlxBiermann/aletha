// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  const electron = join(ctx.root, "node_modules/electron");
  if (!existsSync(electron)) {
    ctx.fail("dependencies are not installed; run pnpm install --frozen-lockfile");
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
 * Starts the app through the runner (`ctx.start`, which owns the process) with a hidden window, a
 * DevTools port the system picks and a fresh profile, and resolves to the DevTools address
 * (what `aletha drive web attach` takes) and the `stop()` of what it started.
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
