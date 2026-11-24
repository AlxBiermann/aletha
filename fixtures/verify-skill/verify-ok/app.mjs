// The app entry of the verify-ok fixture skill: `trellis verify doctor|drive` imports it and calls
// its exports with the runner's ctx. Node builtins only, nothing from Trellis.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Read-only: the app root must hold the page and its server. */
export function doctor(ctx) {
  for (const file of ["index.html", "serve.mjs"]) {
    if (!existsSync(join(ctx.root, file))) {
      ctx.fail(`no ${file} in the app root; pass --root with the app's folder`);
    }
  }
}

/**
 * Starts the app's server through the runner, which owns the process: it waits for the line that
 * names the URL and stops the server's whole process group at `stop()` or at the run's end.
 */
export async function launch(ctx) {
  const server = await ctx.start("node", ["serve.mjs"], {
    ready: /^listening on (http:\/\/\S+)$/,
  });
  return { url: server.match[1], stop: server.stop };
}
