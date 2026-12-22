import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  GATE_CONFIG_PATH,
  RATCHET_ESLINT_CONFIG_PATH,
  initialGateConfig,
  initialPolicy,
  presetsForStacks,
  ratchetDependencies,
  ratchetEslintConfig,
} from "@aletha/core";
import type { SarifStep } from "@aletha/core";

export const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
export const BIN = resolve(import.meta.dirname, "../bin.ts");
const PLUGIN = join(REPO_ROOT, "packages/eslint-plugin/src/index.ts");

/** `word` as one word of a POSIX shell command, whatever it holds. */
export function quote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

export const NODE = quote(process.execPath);

/** How this checkout's CLI and ESLint run from a planned repository. */
export const LINES = {
  run: "npm run",
  cli: `${NODE} ${quote(BIN)}`,
  eslint: `${NODE} ${quote(join(REPO_ROOT, "node_modules/eslint/bin/eslint.js"))}`,
};

interface PlanOptions {
  readonly scripts?: readonly string[];
  readonly sarifSteps?: readonly SarifStep[];
  readonly typescript?: boolean;
}

/** Write the planned gate, policy and ESLint config; link only the parsers this repository installs. */
export function writePlan(
  dir: string,
  stacks: readonly string[],
  { scripts = [], sarifSteps = [], typescript = true }: PlanOptions = {},
): void {
  mkdirSync(join(dir, ".aletha"), { recursive: true });
  const presets = presetsForStacks(stacks);
  const config = initialGateConfig({
    ...LINES,
    presets,
    scripts: { names: scripts, run: LINES.run },
    typescript,
    sarifSteps,
  });
  writeFileSync(join(dir, GATE_CONFIG_PATH), `${JSON.stringify(config, null, 2)}\n`);
  const policy = initialPolicy({ repo: "acme/x" });
  writeFileSync(join(dir, ".aletha/policy.json"), `${JSON.stringify(policy, null, 2)}\n`);
  const eslintConfig = { presets, typescript, plugin: PLUGIN };
  writeFileSync(join(dir, RATCHET_ESLINT_CONFIG_PATH), ratchetEslintConfig(eslintConfig));
  writeFileSync(join(dir, ".aletha/corrections.jsonl"), "");
  appendFileSync(join(dir, ".gitignore"), ".aletha/.cache/\n");
  for (const name of ratchetDependencies(eslintConfig)) {
    const root = name === "typescript-eslint" ? REPO_ROOT : join(REPO_ROOT, "packages/cli");
    const link = join(dir, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(join(root, "node_modules", name), link);
  }
}
