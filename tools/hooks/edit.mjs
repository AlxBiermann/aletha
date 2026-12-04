// Post-edit feedback for agent sessions (#624, PRD J2 step 3): the hook entry of Claude Code's
// `PostToolUse` (`.claude/settings.json`) and omp's `tool_result` (`.omp/hooks/pre/aletha.ts`).
// It runs the vendored `aletha hook edit` of this checkout (`tools/vendor/aletha.mjs`), which runs
// the `edit` commands of `.aletha/gate.json` (format, lint, ratchet) over the files the tool just
// edited, with the harness's stdin unchanged, and passes its answer on: the findings as context
// for the agent. It never blocks, the edit has happened: a bundle that is missing, fails or runs
// over gives no context and one line on stderr, and the stop gate judges the tree as before.
// Usage: node tools/hooks/edit.mjs --harness claude|omp  (hook JSON on stdin; exit 0)
import fs from "node:fs";
import { parseArgs } from "node:util";
import { runBundle } from "../lib/bundle.mjs";
import { ROOT } from "../lib/sh.mjs";
import { BUNDLE } from "../promote.mjs";

/**
 * Above the bundle's own budget for the edit run (`aletha hook edit --budget`, 20 s), below the
 * harnesses' 30 s: a bundle that runs over is ended here, and the edit goes on without context.
 */
export const BUNDLE_TIMEOUT_MS = 25_000;
const HARNESSES = ["claude", "omp"];
const USAGE = "usage: node tools/hooks/edit.mjs --harness claude|omp";

function readStdin() {
  if (process.stdin.isTTY) return "";
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

/**
 * The hook's `{ stdout, stderr }` for the bundle's run `result` (`runBundle`) under `harness`: the
 * bundle's answer when it exited 0, else nothing on stdout and why on stderr. Pure.
 */
export function answer(harness, result) {
  const command = `node ${BUNDLE} hook edit --harness ${harness}`;
  if (result.missing) return { stdout: "", stderr: `edit: ${result.missing}\n` };
  if (result.code === 124) {
    const seconds = BUNDLE_TIMEOUT_MS / 1000;
    return { stdout: "", stderr: `edit: ${command} did not finish within ${seconds} s\n` };
  }
  if (result.code !== 0) {
    return { stdout: "", stderr: `edit: ${command} failed (exit ${result.code})\n` };
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

/** Runs the bundle of the checkout at `root` with the harness's `stdin`: the hook's `answer`. */
export function launch(harness, stdin, root = ROOT) {
  const args = ["hook", "edit", "--harness", harness];
  return answer(harness, runBundle(args, root, root, { input: stdin, timeout: BUNDLE_TIMEOUT_MS }));
}

/** `--harness`, or null after a usage error. */
function harnessArg() {
  try {
    const { values } = parseArgs({ options: { harness: { type: "string" } } });
    return HARNESSES.includes(values.harness) ? values.harness : null;
  } catch {
    return null;
  }
}

function main() {
  const stdin = readStdin();
  const harness = harnessArg();
  if (harness === null) {
    process.stderr.write(`edit: ${USAGE}\n`);
    return;
  }
  const { stdout, stderr } = launch(harness, stdin);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`edit: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}
