// What the gate's script rows share: `typecheck.mjs` and `test.mjs` (#393), and since #394 the
// former Stage 0 checks `dead-code.mjs`, `repo-files.mjs`, `secrets.mjs` and `actions-pinned.mjs`,
// since #395 `agents-md.mjs`, `ratchet.mjs check` and `tools/review.mjs check`, each run on its
// own. Their argument `--root <dir>` (the judged tree, `$ALETHA_GATE_ROOT`), the
// judged tree's own tool binary (`<root>/node_modules/.bin/<name>`, pinned by its protected
// lockfile) run in that tree with colour off, a Stage 0 check's result as a row's, and the row's
// output: only a red check's output or a skip's reason, never a status, `fix:` or `gate:` line,
// which the product runner prints for the row (as Stage 0's `--row` did).
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "../../lib/sh.mjs";

const TOOL_ENV = { NO_COLOR: "1", FORCE_COLOR: "0" };
/** Exit code of a script called with arguments it does not take. */
const USAGE_EXIT = 2;
/** Where the scripts live, relative to the repo root; `main`'s default `dir`. */
const CHECKS_DIR = "tools/gate/checks";

/**
 * The judged tree of a script's arguments, exactly `--root <dir>`, resolved against `cwd`:
 * `{ root }`, or `{ error }` naming the usage (`command`, the words after `node`) or the path that
 * is no directory.
 */
function rootArg(argv, command, cwd = process.cwd()) {
  const usage = `usage: node ${command} --root <dir>`;
  if (argv.length !== 2 || argv[0] !== "--root" || argv[1] === "") return { error: usage };
  const root = resolve(cwd, argv[1]);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return { error: `--root ${argv[1]}: ${root} is not a directory; ${usage}` };
  }
  return { root };
}

/**
 * Runs `<root>/node_modules/.bin/<name>` with `args` in `root`: `{ green, output }`, red with its
 * stdout then its stderr, green without (Stage 0's `--row` printed nothing for a pass); a missing
 * binary is red and says how to get it.
 */
export function runTool(name, args, root) {
  const bin = join(root, "node_modules", ".bin", name);
  if (!existsSync(bin)) {
    return { green: false, output: `${bin} not found; run \`pnpm install\` in ${root}` };
  }
  const result = run(bin, args, { cwd: root, env: TOOL_ENV });
  return result.code === 0 ? { green: true, output: "" } : { green: false, output: result.out };
}

/**
 * A Stage 0 check's result `{ status, output, reason }` as a row's `{ green, output }`: a red
 * check's output, a skip's reason, nothing for a pass (Stage 0's `--row` printed nothing). Pure.
 */
export function rowResult(result) {
  if (result.status === "fail") return { green: false, output: result.output ?? "" };
  return { green: true, output: result.status === "skip" ? result.reason : "" };
}

/**
 * The row of a former Stage 0 check `check(root)`: its result as `rowResult` maps it; a check
 * that throws is red with the error's stack, as Stage 0's runner reported it.
 */
export function checkRow(check) {
  return (root) => {
    try {
      return rowResult(check(root));
    } catch (error) {
      return { green: false, output: error.stack ?? String(error) };
    }
  };
}

/** Prints a row's `output` (when there is one) and sets the exit code: 0 green, 1 red. */
function finish({ green, output }) {
  if (output !== "") console.log(output);
  process.exitCode = green ? 0 : 1;
}

/**
 * Runs `check(root)` for the script's arguments `argv` (default: the process's; a script with a
 * subcommand passes those after it); a usage error exits 2. The usage names `<dir>/<script>`:
 * `script` is the file under `dir` with its subcommand, if any (`ratchet.mjs check`).
 */
export function main(script, check, { argv = process.argv.slice(2), dir = CHECKS_DIR } = {}) {
  const { root, error } = rootArg(argv, `${dir}/${script}`);
  if (error !== undefined) {
    console.error(error);
    process.exitCode = USAGE_EXIT;
    return;
  }
  finish(check(root));
}
