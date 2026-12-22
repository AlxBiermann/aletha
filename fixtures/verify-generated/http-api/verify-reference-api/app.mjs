// The app entry of the verify-reference-api skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

const READY = /^Aletha reference API listening on (http:\/\/127\.0\.0\.1:\d+)$/;

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export async function doctor(ctx) {
  for (const file of ["package.json", "server.mjs", "store.mjs"]) {
    if (!existsSync(join(ctx.root, file))) {
      ctx.fail(`${file} is missing; run git restore ${file}`);
    }
  }
  for (const command of ["node", "pnpm"]) {
    if (!isOnPath(command)) {
      ctx.fail(`${command} is not on the PATH; install the version package.json names`);
    }
  }
  const { engines } = JSON.parse(readFileSync(join(ctx.root, "package.json"), "utf8"));
  const wanted = Number(/\d+/.exec(engines.node)[0]);
  const { out } = await ctx.run("node", ["--version"], { label: "the Node.js that runs the API" });
  const found = Number(/v(\d+)\./.exec(out)[1]);
  if (found < wanted) {
    ctx.fail(`Node.js ${found} is too old; put Node.js ${wanted} or newer first on the PATH`);
  }
}

function isOnPath(command) {
  return (process.env.PATH ?? "").split(delimiter).some((folder) => {
    try {
      accessSync(join(folder, command), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** Starts the API on a new database; `db` is its SQLite file, for `drive db`. */
export async function launch(ctx) {
  const db = join(await ctx.tempDir(), "todos.db");
  return { ...(await startServer(ctx, db)), db };
}

/** Starts the API on the SQLite file `db`, which it creates and seeds when there is none. */
export async function startServer(ctx, db) {
  const server = await ctx.start(
    "pnpm",
    ["--config.verify-deps-before-run=false", "run", "start"],
    { env: { REFERENCE_DB: db, PORT: "0" }, ready: READY },
  );
  return { url: server.match[1], stop: server.stop };
}

/** `aletha drive http` and `aletha drive db` in the run's session, each call with its label. */
export function client(ctx) {
  const drive =
    (tool) =>
    (label, args, expect = {}) =>
      ctx.aletha(["drive", tool, ...args, "--session", ctx.session], { label, ...expect });
  return { http: drive("http"), db: drive("db") };
}
