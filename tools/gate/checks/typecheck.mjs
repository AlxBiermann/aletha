// The `typecheck` row of `.aletha/gate.json` (#393, Stage 0's check before): one
// `tsc --noEmit -p <config>` per `packages/*/tsconfig.json` of the judged tree, in name order, with
// that tree's own `tsc`. Red when one is red: each red config's output follows `<config>:`. Green
// without any such config, printing why it judged nothing.
// Usage: node tools/gate/checks/typecheck.mjs --root <dir>
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { main, runTool } from "./tool.mjs";

const NO_CONFIG = "no packages/*/tsconfig.json";

/** `packages/<name>/tsconfig.json` of each package directory of `root` that has one, sorted. */
function packageTsconfigs(root) {
  const packagesDir = join(root, "packages");
  if (!existsSync(packagesDir)) return [];
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}/tsconfig.json`)
    .filter((file) => existsSync(join(root, file)))
    .sort();
}

/**
 * The row's result for each config's run `{ config, green, output }`, in order: `{ green, output }`
 * with the red configs' outputs, each after `<config>:`; no configs is green with `NO_CONFIG`. Pure.
 */
export function typecheckResult(runs) {
  if (runs.length === 0) return { green: true, output: NO_CONFIG };
  const red = runs.filter((entry) => !entry.green);
  if (red.length === 0) return { green: true, output: "" };
  return { green: false, output: red.map((r) => `${r.config}:\n${r.output}`).join("\n") };
}

if (import.meta.main) {
  main("typecheck.mjs", (root) =>
    typecheckResult(
      packageTsconfigs(root).map((config) => ({
        config,
        ...runTool("tsc", ["--noEmit", "-p", config], root),
      })),
    ),
  );
}
