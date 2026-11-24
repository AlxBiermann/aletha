// The app entry of the verify-ok fixture skill: `trellis verify doctor|drive` imports it and calls
// its exports with the runner's ctx. Node builtins only, nothing from Trellis.
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript" };

/** Read-only: the app root must hold the page. */
export function doctor(ctx) {
  if (!existsSync(join(ctx.root, "index.html"))) {
    ctx.fail("no index.html in the app root; pass --root with the app's folder");
  }
}

/** Serves `ctx.root` on 127.0.0.1 at an ephemeral port; `stop()` closes only this server. */
export function launch(ctx) {
  const server = createServer((request, response) => {
    const path = normalize(new URL(request.url, "http://localhost").pathname);
    const file = join(ctx.root, path === "/" ? "index.html" : path);
    if (!file.startsWith(ctx.root + sep) || !existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const stop = () =>
        new Promise((done) => {
          server.closeAllConnections();
          server.close(() => done());
        });
      resolve({ url: `http://127.0.0.1:${server.address().port}/`, stop });
    });
  });
}
