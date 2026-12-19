// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/** The install, as smoke.mjs at the root of the repository names it. */
export const INSTALL = ["uv", "sync", "--frozen", "--no-install-workspace", "--no-build"];

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export async function doctor(ctx) {
  const install = INSTALL.join(" ");
  const path = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  if (!path.some((dir) => existsSync(join(dir, "uv")))) {
    ctx.fail("uv is not on PATH; install uv (https://docs.astral.sh/uv/), then run " + install);
  }
  for (const file of [".venv/bin/python", ".venv/bin/uvicorn"]) {
    if (!existsSync(join(ctx.root, file))) {
      ctx.fail(`${file} is missing, the environment is not installed; run ${install}`);
    }
  }
  const { out } = await ctx.run("sh", ["-c", '"$@"; echo "exit: $?"', "sh", ...INSTALL, "--check"], {
    label: "the environment matches uv.lock",
    includes: ["exit: "],
  });
  if (!out.includes("exit: 0")) ctx.fail(`the environment is outdated; run ${install}`);
}

/**
 * Starts the app through the runner (`ctx.start`, which owns the process) and resolves to its URL
 * and the `stop()` of what it started. The same uvicorn command as smoke.mjs: one worker, no
 * reloader, port 0, no bytecode written into the checkout.
 */
export async function launch(ctx) {
  const server = await ctx.start(
    join(ctx.root, ".venv/bin/python"),
    [
      "-B",
      "-m",
      "uvicorn",
      "reference_app.web:app",
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--workers",
      "1",
      "--no-use-colors",
      "--no-access-log",
    ],
    { ready: /Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/, timeout: 30 },
  );
  return { url: server.match[1], stop: server.stop };
}
