// The app entry of the verify-reference-cli skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SOURCES = ["todo.mjs", "store.mjs", "ui.mjs"];

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export async function doctor(ctx) {
  for (const file of ["package.json", ...SOURCES]) {
    if (!existsSync(join(ctx.root, file))) {
      ctx.fail(`${file} is missing; run git checkout -- ${file}`);
    }
  }
  try {
    accessSync(join(ctx.root, "todo.mjs"), constants.X_OK);
  } catch {
    ctx.fail("todo.mjs is not executable; run chmod +x todo.mjs");
  }
  const { engines } = JSON.parse(readFileSync(join(ctx.root, "package.json"), "utf8"));
  const wanted = Number(/\d+/.exec(engines.node)[0]);
  const { out } = await ctx.run("node", ["--version"], { label: "the node that runs todo.mjs" });
  const found = Number(/v(\d+)\./.exec(out)?.[1]);
  if (!(found >= wanted)) {
    ctx.fail(`node on the PATH is not ${engines.node}; put Node ${wanted} or newer first on the PATH`);
  }
}

/** Starts nothing: gives the drivers the command and an empty folder for its state. */
export async function launch(ctx) {
  const data = await ctx.tempDir();
  const file = join(data, "todos.json");
  return {
    url: null,
    stop: () => {},
    data,
    file,
    command: ["env", `TODO_FILE=${file}`, "./todo.mjs"],
  };
}

/** Runs `todo <args>` without a terminal; its lines come marked `out: ` and `err: `. */
export function once(ctx, app, label, args, expect = {}) {
  const script = `"$@" >"$0/out" 2>"$0/err"; code=$?
sed 's/^/out: /' "$0/out"; sed 's/^/err: /' "$0/err"; exit $code`;
  return ctx.run("sh", ["-c", script, app.data, ...app.command, ...args], { label, ...expect });
}

/** Calls `aletha drive tty <action>` in the run's own terminal session. */
export function tty(ctx, label, [action, ...rest], expect = {}) {
  const call = ["drive", "tty", action, "--session", ctx.session, ...rest];
  return ctx.aletha(call, { label, ...expect });
}

/** Fails unless the todo file holds exactly `todos`, each a `[title, done]`, in this order. */
export async function stored(ctx, app, label, todos) {
  const { out } = await ctx.run("cat", [app.file], { label });
  const expected = JSON.stringify(todos.map(([title, done]) => ({ title, done })));
  if (JSON.stringify(JSON.parse(out)) !== expected) ctx.fail(`${label}: expected ${expected}`);
}
