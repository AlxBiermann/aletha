// Smoke check of this reference fixture (docs/architecture/reference-fixtures.md, "Smoke
// contract"): adds todos, lists them, answers the prompt, toggles one in the full-screen view and
// leaves it, all through piped input, and prints `smoke ok: <name>` as the last line. Node builtins
// only: there is nothing to install or build.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const NAME = basename(DIR);
const TIMEOUT_MS = 20_000;

const data = mkdtempSync(join(tmpdir(), "reference-cli-"));
const env = { ...process.env, TODO_FILE: join(data, "todos.json") };

function fail(message) {
  throw new Error(message);
}

/** Runs `todo <args>` with `input` piped in and checks its exit code; returns what it printed. */
function todo(args, { input = "", code = 0 } = {}) {
  const options = { cwd: DIR, env, input, encoding: "utf8", timeout: TIMEOUT_MS };
  const result = spawnSync(process.execPath, ["todo.mjs", ...args], options);
  const what = `todo ${args.join(" ")}`;
  if (result.error) fail(`${what}: ${result.error.message}`);
  if (result.status !== code) fail(`${what}: expected exit ${code}, got ${result.status}`);
  return result;
}

function check(what, got, expected) {
  if (got !== expected)
    fail(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
}

try {
  todo(["add", "Buy milk"]);
  todo(["add", "Walk dog"]);
  check("an empty text", todo(["add", ""], { code: 2 }).stdout, "");
  todo(["rm", "1"], { input: "n\n", code: 1 });
  const view = todo(["ui"], { input: "\x1b[B q" }).stdout;
  if (!view.endsWith("\x1b[?1049l")) fail("todo ui did not give the terminal back");
  check("the list", todo(["list"]).stdout, "1. [ ] Buy milk\n2. [x] Walk dog\n");
  todo(["rm", "1"], { input: "y\n" });
  check("the list after rm", todo(["list"]).stdout, "1. [x] Walk dog\n");
  console.log(`smoke ok: ${NAME}`);
} catch (error) {
  console.error(`smoke failed: ${NAME}: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  rmSync(data, { recursive: true, force: true });
}
