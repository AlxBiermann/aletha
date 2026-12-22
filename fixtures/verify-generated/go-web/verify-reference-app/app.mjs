// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const PACKAGE = "./cmd/web";
// The files internal/web/web.go serves. `go list` notices a missing static folder, not a missing file in it.
const PAGE = ["index.html", "app.js", "styles.css"].map((name) => `internal/web/static/${name}`);

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  // GOPROXY=off: `go list` then reports a missing module or toolchain instead of downloading it.
  const list = spawnSync("go", ["list", "-mod=readonly", "-deps", PACKAGE], {
    cwd: ctx.root,
    encoding: "utf8",
    env: { ...process.env, GOPROXY: "off" },
  });
  if (list.error) {
    ctx.fail(`go does not run (${list.error.message}); install the Go version go.mod names`);
  }
  if (list.status !== 0) {
    const problem = list.stderr.trim();
    if (/requires go >=/.test(problem)) {
      ctx.fail(`${problem}; install the Go version go.mod names`);
    }
    if (/lookup disabled|missing go\.sum entry|no required module/.test(problem)) {
      ctx.fail(`${problem}; run go mod download`);
    }
    ctx.fail(`go cannot load ${PACKAGE}: ${problem}; repair or restore the file it names`);
  }
  for (const file of PAGE) {
    if (!existsSync(join(ctx.root, file))) {
      ctx.fail(`${file} is missing; run git restore ${file}`);
    }
  }
}

/**
 * Compiles and starts the app with `go run` on a free port of the loopback interface and resolves to
 * the URL it printed and the `stop()` of the process.
 */
export async function launch(ctx) {
  const server = await ctx.start(
    "go",
    ["run", "-mod=readonly", PACKAGE, "-addr", "127.0.0.1:0"],
    { ready: /^reference-web listening on (http:\/\/127\.0\.0\.1:\d+)$/, timeout: 180 },
  );
  return { url: server.match[1], stop: server.stop };
}

/**
 * The browser of this run. `web(label, args, expect)` is one `aletha drive web` call in the run's
 * session and resolves to `{ code, out }`.
 */
export function browser(ctx) {
  return (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
}
