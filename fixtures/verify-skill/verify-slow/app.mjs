// The app entry of the verify-slow fixture skill: its launch waits for a ready line the app's
// server never prints, so every drive fails in `launch` when the wait of 3 seconds is over (or
// earlier at the run's `--timeout`). Node builtins only, nothing from Trellis.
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

/** Starts `serve.mjs`, which prints `listening on <url>`, and waits for `ready to serve <url>`. */
export async function launch(ctx) {
  const server = await ctx.start("node", ["serve.mjs"], {
    ready: /^ready to serve (http:\/\/\S+)$/,
    timeout: 3,
  });
  return { url: server.match[1], stop: server.stop };
}
