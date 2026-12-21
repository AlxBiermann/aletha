// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/** The repository's own install (`install` in smoke.mjs), flags included. */
const INSTALL = ["uv", "sync", "--frozen", "--no-install-workspace", "--no-build"];
const FIX = `run ${INSTALL.join(" ")}`;

/** Read-only: checks that the environment is there and matches uv.lock, and names the fix. */
export async function doctor(ctx) {
  const path = (process.env.PATH ?? "").split(delimiter);
  if (!path.some((folder) => folder && existsSync(join(folder, "uv")))) {
    ctx.fail("uv is not on the PATH; install it (https://docs.astral.sh/uv/) and add it to the PATH");
  }
  for (const file of [".venv/bin/python", ".venv/bin/uvicorn"]) {
    if (!existsSync(join(ctx.root, file))) ctx.fail(`${file} is missing; ${FIX}`);
  }
  const { out } = await ctx.run("sh", ["-c", '"$@"; echo "exit: $?"', "sh", ...INSTALL, "--check"], {
    label: "the environment matches uv.lock",
    includes: ["exit: "],
  });
  if (!out.includes("exit: 0")) ctx.fail(`the environment does not match uv.lock; ${FIX}`);
}

/** Starts uvicorn with the arguments of smoke.mjs on a free port; the app keeps no data. */
export async function launch(ctx) {
  const args = ["-B", "-m", "uvicorn", "reference_app.web:app"];
  args.push("--host", "127.0.0.1", "--port", "0", "--workers", "1");
  args.push("--no-use-colors", "--no-access-log");
  const server = await ctx.start(".venv/bin/python", args, {
    ready: /Uvicorn running on (http:\/\/127\.0\.0\.1:[1-9]\d*) /,
  });
  return { url: server.match[1], stop: server.stop };
}

/**
 * The `aletha drive web` calls of one run, all in the run's session:
 * `await web(label, [action, ...args], expect)`, resolving to `{ code, out }`.
 */
export function browser(ctx) {
  return (label, args, expect = {}) =>
    ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
}
